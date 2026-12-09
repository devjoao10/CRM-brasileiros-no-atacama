"""
BIA-RESILIENCIA-01 — roda os testes JS do BIA V4 dentro da suite Python.

Os módulos de `n8n/bia_v4/code/` (entrada, triagem, decisão, estado, Expedições 2027,
situação e guarda de saída) são JS puro que o build transforma em Code nodes do n8n.
Os testes deles usam `node:test` (`n8n/bia_v4/tests/*.test.mjs`). O CI só executa
`python tests/test_*.py`, então este arquivo é a ponte: sem ele nada exerceria a
lógica que decide handoff, fila e texto seguro para o cliente.

Por que NÃO `node --test n8n/bia_v4/tests/`: no Node 24 (v24.21.0, medido) um argumento
que é diretório não é varrido, vira "módulo" (MODULE_NOT_FOUND, exit 1). A descoberta
padrão (sem argumento), rodando de dentro da pasta, funciona e ignora helpers que não
casam com *.test.mjs (ex.: `_compat_n8n.mjs`).

`node` ausente do PATH não reprova a suite: avisa em voz alta e sai com 0 (o CI roda
`python "$t" || fail=1`, então sair != 0 por falta de Node reprovaria PRs que nem tocam
nisto; o runner ubuntu do GitHub costuma trazer Node). Qualquer falha de teste JS reprova.

Rodar:  python tests/test_bia_v4_codigo.py
"""
import pathlib
import shutil
import subprocess
import sys

RAIZ = pathlib.Path(__file__).resolve().parent.parent
PASTA_TESTES_JS = RAIZ / "n8n" / "bia_v4" / "tests"
LIMITE_SEGUNDOS = 300

failures: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        failures.append(msg)
        print(f"FAIL: {msg}")


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        # a saída do node traz acentos e símbolos; redirecionada no Windows ela sai em cp1252
        # (acentos viram lixo) e um caractere sem tradução não pode derrubar o teste
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    node = shutil.which("node")
    if node is None:
        print(
            "AVISO: 'node' não encontrado no PATH — os testes JS do BIA V4 "
            "(n8n/bia_v4/tests) NÃO foram executados (SKIP)."
        )
        return 0

    check(PASTA_TESTES_JS.is_dir(), f"pasta de testes inexistente: {PASTA_TESTES_JS}")
    arquivos = sorted(PASTA_TESTES_JS.glob("*.test.mjs")) if PASTA_TESTES_JS.is_dir() else []
    check(bool(arquivos), "nenhum *.test.mjs em n8n/bia_v4/tests — rodar zero testes não prova nada")
    if failures:
        return 1

    try:
        resultado = subprocess.run(
            [node, "--test"],
            cwd=PASTA_TESTES_JS,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=LIMITE_SEGUNDOS,
        )
    except subprocess.TimeoutExpired:
        check(False, f"node --test passou de {LIMITE_SEGUNDOS}s")
        return 1

    saida = (resultado.stdout or "") + (resultado.stderr or "")
    check(
        resultado.returncode == 0,
        f"node --test saiu com código {resultado.returncode} ({len(arquivos)} arquivo(s) de teste)",
    )
    if failures:
        print(saida[-6000:])
        return 1

    print(f"OK: node --test passou em {len(arquivos)} arquivo(s) de n8n/bia_v4/tests")
    return 0


if __name__ == "__main__":
    sys.exit(main())
