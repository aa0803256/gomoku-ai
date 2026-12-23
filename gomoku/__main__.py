"""Launch the local referee and spectator web server."""

import argparse
import asyncio
import logging
import sys
import webbrowser
from pathlib import Path

from aiohttp import ClientError, ClientSession, ClientTimeout, web

from .arena import Arena
from .service import TournamentService
from .web import create_app


BUILTIN_BOTS = ("greedy", "mcts", "alphabeta")


def local_host(host):
    return {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)


async def wait_for_startup(url, children):
    try:
        async with asyncio.timeout(10), ClientSession(
            trust_env=False, timeout=ClientTimeout(total=1),
        ) as client:
            while True:
                for name, child in zip(BUILTIN_BOTS, children):
                    if child.returncode is not None:
                        raise RuntimeError(f"选手 {name} 提前退出（退出码 {child.returncode}）。")
                try:
                    async with client.get(url) as home, client.get(f"{url}api/players") as roster:
                        if home.status == 200 and roster.status == 200:
                            online = {player["name"] for player in await roster.json()
                                      if player["online"]}
                            if set(BUILTIN_BOTS) <= online:
                                return
                except (ClientError, TimeoutError):
                    pass
                await asyncio.sleep(0.1)
    except TimeoutError as error:
        raise RuntimeError("等待首页和三个选手就绪超时，请检查启动日志。") from error


async def run(args):
    arena = Arena()
    logging.info("赛事数据 %s", args.data.resolve())
    service = TournamentService(arena, args.data)
    service.mount_experiments(Path(__file__).resolve().parents[1] / "docs" / "experiments")
    runner = web.AppRunner(create_app(service), shutdown_timeout=3)
    children = []
    listener = None
    try:
        try:
            listener = await arena.listen(args.tcp_host, args.tcp_port)
        except OSError as error:
            raise RuntimeError(f"选手 TCP 无法监听 {args.tcp_host}:{args.tcp_port}，"
                               f"请检查端口占用或监听地址。{error}") from error
        tcp_port = listener.sockets[0].getsockname()[1]
        await runner.setup()
        site = web.TCPSite(runner, args.web_host, args.web_port)
        try:
            await site.start()
        except OSError as error:
            raise RuntimeError(f"网页无法监听 {args.web_host}:{args.web_port}，"
                               f"请检查端口占用或监听地址。{error}") from error
        web_port = runner.addresses[0][1]
        logging.info("观战与赛事管理 http://%s:%s", args.web_host, web_port)
        logging.info("选手 TCP %s:%s", args.tcp_host, tcp_port)
        if args.with_bots:
            host = local_host(args.tcp_host)
            for mode in BUILTIN_BOTS:
                children.append(await asyncio.create_subprocess_exec(
                    sys.executable, "-B", "-m", "gomoku.bots", "--algo", mode,
                    "--host", host, "--port", str(tcp_port), "--telemetry", args.telemetry,
                    "--profile", args.bot_profile))
            web_host = local_host(args.web_host)
            if ":" in web_host:
                web_host = f"[{web_host}]"
            url = f"http://{web_host}:{web_port}/"
            await wait_for_startup(url, children)
            logging.info("首页和三个选手已就绪 %s", url)
            if args.open_browser:
                try:
                    opened = await asyncio.to_thread(webbrowser.open, url)
                except (OSError, webbrowser.Error):
                    opened = False
                if not opened:
                    logging.warning("无法打开默认浏览器，请手动访问 %s", url)
        await asyncio.Event().wait()
    finally:
        if listener is not None:
            listener.close()
        await runner.cleanup()
        await service.close()
        await arena.close()
        if listener is not None:
            await listener.wait_closed()
        for child in children:
            if child.returncode is None:
                try:
                    child.terminate()
                except ProcessLookupError:
                    pass
        if children:
            await asyncio.gather(*(child.wait() for child in children))


def main():
    parser = argparse.ArgumentParser(description="五子棋机器博弈主控")
    parser.add_argument("--tcp-host", default="127.0.0.1")
    parser.add_argument("--tcp-port", default=8765, type=int)
    parser.add_argument("--web-host", default="127.0.0.1")
    parser.add_argument("--web-port", default=8080, type=int)
    parser.add_argument("--data", default=Path(__file__).resolve().parents[1] / "data", type=Path,
                        help="保存比赛配置与棋谱的目录")
    parser.add_argument("--with-bots", action="store_true", help="同时启动三个独立选手")
    parser.add_argument("--bot-profile", choices=("baseline", "correctness", "tactical"),
                        default="baseline", help="联启选手的算法配置")
    parser.add_argument("--open-browser", action=argparse.BooleanOptionalAction, help="选手和首页就绪后打开默认浏览器")
    parser.add_argument("--telemetry", choices=("off", "basic", "full"), default="full")
    args = parser.parse_args()
    if args.open_browser and not args.with_bots:
        parser.error("--open-browser 需要与 --with-bots 一起使用")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    try:
        asyncio.run(run(args))
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError) as error:
        logging.error("启动失败：%s", error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
