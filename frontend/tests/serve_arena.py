"""Run the standard judge and three AI clients until the test runner requests shutdown."""

import asyncio
import logging
import sys
from argparse import Namespace
from contextlib import suppress
from pathlib import Path

from gomoku.__main__ import run


async def main():
    web, tcp, data = sys.argv[1:]
    data_dir = Path(data)
    stop_file = data_dir / "stop-test-server"

    async def watch_stop():
        while not stop_file.exists():
            await asyncio.sleep(.10)

    server = asyncio.create_task(run(Namespace(
        tcp_host="127.0.0.1", tcp_port=int(tcp), web_host="127.0.0.1", web_port=int(web),
        data=data_dir, with_bots=True, open_browser=False, telemetry="full", bot_profile="baseline",
    )))
    stop_request = asyncio.create_task(watch_stop())
    done, _ = await asyncio.wait((server, stop_request), return_when=asyncio.FIRST_COMPLETED)
    if stop_request in done:
        server.cancel()
    else:
        stop_request.cancel()
    with suppress(asyncio.CancelledError):
        await server


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    asyncio.run(main())
