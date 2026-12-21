#!/usr/bin/env python3
"""
Prepara a base de bairros a partir do CNEFE (Censo 2022, IBGE).

Baixa o arquivo de cada cidade listada em bairros/pedido.txt, guarda só
o nome do bairro (DSC_LOCALIDADE) e pontos do mapa (uma grade de ~110 m),
sem nenhum endereço, e grava em quadradinhos de 0,05 grau (~5,5 km):

  bairros/t/<lat>_<lng>.json   ->  {"m": {"<cod_municipio>": {"Bairro": [lat,lng, lat,lng, ...]}}}
  (lat/lng em milésimos de grau, inteiros)
  bairros/municipios.json      ->  {"<cod>": {"nome":..., "uf":..., "bairros":N, "pontos":N, "gerado":...}}

O arquivo bruto do IBGE é apagado depois de processado.
Uso: python3 tools/cnefe/build.py [--lista bairros/pedido.txt] [--arquivo local.zip --codigo 35_SP/3550308_SAO_PAULO]
"""
import argparse, csv, re, io, json, math, os, sys, tempfile, time, urllib.request, zipfile
from datetime import datetime, timezone

BASE = "https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/Municipio/"
GRADE = 1000          # pontos em milésimos de grau (~110 m)
TILE = 50             # quadradinho = 50 milésimos = 0,05 grau
NIVEIS_OK = {"1", "2", "3", "4"}   # NV_GEO_COORD 5 (localidade) e 6 (setor) são imprecisos
RAIZ = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "bairros")

csv.field_size_limit(10**7)


def baixar(url, destino):
    for tentativa in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "pedido-facil-bairros/1.0"})
            with urllib.request.urlopen(req, timeout=120) as r, open(destino, "wb") as f:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    f.write(b)
            return
        except Exception as e:
            print(f"  falha ao baixar (tentativa {tentativa + 1}): {e}", flush=True)
            time.sleep(10 * (tentativa + 1))
    raise SystemExit(f"Não consegui baixar {url}")


def abrir_csv(zpath):
    z = zipfile.ZipFile(zpath)
    nomes = [n for n in z.namelist() if n.lower().endswith(".csv")]
    if not nomes:
        raise SystemExit("O zip não tem CSV: " + ", ".join(z.namelist()))
    bruto = z.open(nomes[0])
    cabeca = bruto.peek(4096)[:4096] if hasattr(bruto, "peek") else b""
    try:
        cabeca.decode("utf-8")
        enc = "utf-8-sig"
    except UnicodeDecodeError:
        enc = "latin-1"
    texto = io.TextIOWrapper(bruto, encoding=enc, errors="replace", newline="")
    primeira = texto.readline()
    sep = ";" if primeira.count(";") >= primeira.count(",") else ","
    campos = [c.strip().strip('"').upper() for c in primeira.rstrip("\r\n").split(sep)]
    return csv.reader(texto, delimiter=sep), campos


def limpa_nome(s):
    s = " ".join((s or "").split())
    if not s:
        return ""
    # o CNEFE costuma vir em MAIÚSCULAS; deixa "Parque Santo Antonio" legível
    if s.isupper():
        pequenas = {"DA", "DE", "DO", "DAS", "DOS", "E", "D"}
        s = " ".join(p.capitalize() if i == 0 or p not in pequenas else p.lower() for i, p in enumerate(s.split(" ")))
    return s


def resolver(codigo):
    """Aceita '35_SP/3550308_SAO_PAULO' ou só o código '3552809': procura o arquivo na pasta do estado."""
    if "/" in codigo and "_" in codigo.split("/")[1]:
        return codigo
    cod = codigo.split("/")[-1].strip()
    uf_cod = cod[:2]
    req = urllib.request.Request(BASE, headers={"User-Agent": "pedido-facil-bairros/1.0"})
    html = urllib.request.urlopen(req, timeout=60).read().decode("latin-1")
    pastas = sorted(set(re.findall(r'href="(' + uf_cod + r'_[A-Z]{2})/"', html)))
    if not pastas:
        raise RuntimeError(f"pasta do estado {uf_cod} não encontrada")
    req = urllib.request.Request(BASE + pastas[0] + "/", headers={"User-Agent": "pedido-facil-bairros/1.0"})
    html = urllib.request.urlopen(req, timeout=60).read().decode("latin-1")
    achou = re.findall(r'href="(' + cod + r'_[^"/]+)\.zip"', html)
    if not achou:
        raise RuntimeError(f"arquivo do município {cod} não encontrado em {pastas[0]}")
    return pastas[0] + "/" + achou[0]


def nome_ibge(cod, reserva):
    try:
        req = urllib.request.Request("https://servicodados.ibge.gov.br/api/v1/localidades/municipios/" + cod,
                                     headers={"User-Agent": "pedido-facil-bairros/1.0"})
        d = json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
        if isinstance(d, dict) and d.get("nome"):
            return d["nome"]
    except Exception as e:
        print(f"  (nome oficial indisponível: {e})", flush=True)
    return reserva


def processar(zpath, codigo):
    leitor, campos = abrir_csv(zpath)
    need = ["COD_MUNICIPIO", "DSC_LOCALIDADE", "LATITUDE", "LONGITUDE"]
    faltam = [c for c in need if c not in campos]
    if faltam:
        raise SystemExit(f"Colunas não encontradas: {faltam}. Colunas do arquivo: {campos}")
    i_mun, i_loc, i_lat, i_lng = (campos.index(c) for c in need)
    i_nv = campos.index("NV_GEO_COORD") if "NV_GEO_COORD" in campos else None
    pontos = {}      # cod_mun -> bairro -> set((la, lo))
    linhas = usadas = 0
    niveis = {}
    for row in leitor:
        linhas += 1
        if len(row) <= max(i_mun, i_loc, i_lat, i_lng):
            continue
        if i_nv is not None:
            nv = row[i_nv].strip()
            niveis[nv] = niveis.get(nv, 0) + 1
            if nv and nv not in NIVEIS_OK:
                continue
        nome = limpa_nome(row[i_loc])
        if not nome:
            continue
        try:
            la = float(row[i_lat].replace(",", "."))
            lo = float(row[i_lng].replace(",", "."))
        except ValueError:
            continue
        if not (-35 < la < 6 and -75 < lo < -28):
            continue
        mun = row[i_mun].strip()
        pontos.setdefault(mun, {}).setdefault(nome, set()).add((round(la * GRADE), round(lo * GRADE)))
        usadas += 1
    print(f"  linhas: {linhas}, usadas: {usadas}, níveis de coordenada: {dict(sorted(niveis.items()))}", flush=True)
    return pontos


def chave_tile(la, lo):
    return f"{math.floor(la / TILE)}_{math.floor(lo / TILE)}"


def gravar(pontos, codigo, munis):
    tdir = os.path.join(RAIZ, "t")
    os.makedirs(tdir, exist_ok=True)
    uf, arq = codigo.split("/")
    nome_mun = arq.split("_", 1)[1].replace("_", " ") if "_" in arq else arq
    for mun, bairros in pontos.items():
        # tira o que já havia desse município em todos os quadradinhos (reprocessamento)
        for f in os.listdir(tdir):
            p = os.path.join(tdir, f)
            with open(p, encoding="utf-8") as fh:
                d = json.load(fh)
            if mun in d.get("m", {}):
                del d["m"][mun]
                with open(p, "w", encoding="utf-8") as fh:
                    json.dump(d, fh, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        porTile = {}
        total = 0
        for nome, cel in bairros.items():
            for la, lo in cel:
                porTile.setdefault(chave_tile(la, lo), {}).setdefault(nome, []).extend((la, lo))
                total += 1
        for k, bs in porTile.items():
            p = os.path.join(tdir, k + ".json")
            d = {"m": {}}
            if os.path.exists(p):
                with open(p, encoding="utf-8") as fh:
                    d = json.load(fh)
            d.setdefault("m", {})[mun] = {n: v for n, v in sorted(bs.items())}
            with open(p, "w", encoding="utf-8") as fh:
                json.dump(d, fh, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        munis[mun] = {
            "nome": nome_ibge(mun, limpa_nome(nome_mun)),
            "uf": uf.split("_")[-1],
            "bairros": len(bairros),
            "pontos": total,
            "quadradinhos": len(porTile),
            "gerado": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        }
        print(f"  município {mun}: {len(bairros)} bairros, {total} pontos, {len(porTile)} quadradinhos", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lista", default=os.path.join(RAIZ, "pedido.txt"))
    ap.add_argument("--arquivo", help="zip já baixado (teste local)")
    ap.add_argument("--codigo", help="UF/ARQUIVO, ex.: 35_SP/3550308_SAO_PAULO")
    ap.add_argument("--refazer", action="store_true", help="processa de novo cidades já preparadas")
    a = ap.parse_args()

    mpath = os.path.join(RAIZ, "municipios.json")
    munis = json.load(open(mpath, encoding="utf-8")) if os.path.exists(mpath) else {}

    if a.arquivo:
        itens = [(a.codigo, a.arquivo)]
    else:
        itens = []
        for linha in open(a.lista, encoding="utf-8"):
            linha = linha.split("#")[0].strip()
            if linha:
                itens.append((linha, None))
    falhas = []
    for codigo, local in itens:
        print(f"== {codigo}", flush=True)
        t0 = time.time()
        try:
            if not local:
                codigo = resolver(codigo)
                cod = codigo.split("/")[1].split("_")[0]
                if cod in munis and not a.refazer:
                    print(f"  já preparado em {munis[cod].get('gerado')}, pulando", flush=True)
                    continue
                print(f"  arquivo: {codigo}.zip", flush=True)
            with tempfile.TemporaryDirectory() as tmp:
                z = local
                if not z:
                    z = os.path.join(tmp, "m.zip")
                    baixar(BASE + codigo + ".zip", z)
                    print(f"  baixado: {os.path.getsize(z) / 1e6:.1f} MB em {time.time() - t0:.0f}s", flush=True)
                pontos = processar(z, codigo)
            gravar(pontos, codigo, munis)
            print(f"  pronto em {time.time() - t0:.0f}s", flush=True)
        except (Exception, SystemExit) as e:
            print(f"  ERRO: {e}", flush=True)
            falhas.append(codigo)

    with open(mpath, "w", encoding="utf-8") as fh:
        json.dump(munis, fh, ensure_ascii=False, indent=1, sort_keys=True)
    tam = sum(os.path.getsize(os.path.join(RAIZ, "t", f)) for f in os.listdir(os.path.join(RAIZ, "t")))
    print(f"Total dos quadradinhos: {tam / 1e6:.2f} MB", flush=True)
    if falhas:
        print("Cidades com erro: " + ", ".join(falhas), flush=True)


if __name__ == "__main__":
    main()
