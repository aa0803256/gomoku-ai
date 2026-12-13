"""Compile the C++17 Gomoku search engine and run a minimal PING/QUIT smoke check."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys


PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SRC = PROJECT_ROOT / "cpp" / "gomoku_engine.cpp"
DEFAULT_OUT = PROJECT_ROOT / "cpp" / ("gomoku_engine.exe" if sys.platform == "win32" else "gomoku_engine")


def build_cpp(source=DEFAULT_SRC, output=DEFAULT_OUT, compiler=None):
    compiler = compiler or shutil.which("g++") or shutil.which("clang++")
    if not compiler:
        raise RuntimeError("未找到 C++17 编译器（g++ 或 clang++），请先安装并加入 PATH。")
    source = Path(source).resolve(strict=True)
    output = Path(output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        compiler,
        "-std=c++17",
        "-O3",
        "-Wall",
        "-Wextra",
        "-Werror",
    ]
    if sys.platform == "win32" and Path(compiler).stem.startswith("g++"):
        cmd.extend(["-static-libgcc", "-static-libstdc++"])
    cmd.extend(["-o", str(output), str(source)])
    subprocess.run(cmd, check=True)

    probe = subprocess.run(
        [str(output)],
        input="PING\nQUIT\n",
        text=True,
        capture_output=True,
        timeout=5,
        check=True,
    )
    if probe.stdout.strip() != "PONG":
        raise RuntimeError(f"引擎冒烟测试失败，输出为：{probe.stdout!r}")
    return output


def main(argv=None):
    parser = argparse.ArgumentParser(description="编译 C++17 五子棋搜索子进程")
    parser.add_argument("--source", type=Path, default=DEFAULT_SRC)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--compiler", help="指定 g++ 或 clang++ 路径")
    args = parser.parse_args(argv)
    built = build_cpp(args.source, args.output, args.compiler)
    print(f"Built and verified: {built}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
