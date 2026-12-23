"""Local tournament dashboard and coalesced live updates."""

import asyncio
from contextlib import suppress
from pathlib import Path
from zipfile import BadZipFile

from aiohttp import web

from .replay_analysis import ReplayAnalysis
from .experiments import catalogue
from .service import ServiceError


STATIC_DIR = Path(__file__).with_name("static")


def _error(status, code, message):
    return web.json_response({"code": code, "message": message}, status=status)


@web.middleware
async def _api_errors(request, handler):
    try:
        return await handler(request)
    except ServiceError as exc:
        return _error(exc.status, exc.code, str(exc))
    except web.HTTPException as exc:
        if request.path.startswith("/api/"):
            return _error(exc.status, f"HTTP_{exc.status}", exc.reason)
        raise


def create_app(service):
    app = web.Application(middlewares=[_api_errors])
    sockets = set()
    replay_analysis = ReplayAnalysis()

    async def players(request):
        return web.json_response(service.arena.players())

    async def experiments(request):
        try:
            runs = await asyncio.to_thread(catalogue)
        except (OSError, ValueError, KeyError, IndexError, TypeError, BadZipFile):
            return _error(503, "ARCHIVE_INVALID", "实验档案缺失或校验失败，请核对研究数据。")
        return web.json_response({"runs": runs, "available": list(service.archives)})

    async def openings(request):
        return web.json_response(service.openings())

    async def tournaments(request):
        return web.json_response(service.history())

    async def json_body(request):
        try:
            options = await request.json()
        except ValueError as exc:
            raise ServiceError(400, "INVALID_JSON", "请求体应为合法 JSON。") from exc
        return options

    async def create_tournament(request):
        return web.json_response(await service.create_tournament(await json_body(request)), status=201)

    async def create_human_game(request):
        return web.json_response(await service.create_human_game(await json_body(request)), status=201)

    async def human_action(request):
        service.human_action(request.match_info["game_id"], await json_body(request))
        return web.json_response({"accepted": True})

    async def stop_tournament(request):
        return web.json_response(service.stop_tournament(request.match_info["tournament_id"]))

    async def tournament(request):
        item = service.tournament(request.match_info["tournament_id"])
        if item is None:
            raise ServiceError(404, "TOURNAMENT_NOT_FOUND", "未找到该赛事。")
        return web.json_response(item)

    async def remove_history(request):
        await service.remove_history(request.match_info["tournament_id"])
        return web.json_response(service.history())

    async def game(request):
        game_id = request.match_info["game_id"]
        item = await asyncio.to_thread(service.read_game, game_id)
        if item is None:
            raise ServiceError(404, "GAME_NOT_FOUND", "未找到已保存的棋谱。")
        return web.json_response(item)

    async def analyze_replay(request):
        if request.content_length is not None and request.content_length > 12_000:
            raise ServiceError(413, "REPLAY_POSITION_TOO_LARGE", "棋步请求过大。")
        body = await json_body(request)
        moves = body.get("moves") if isinstance(body, dict) else None
        return web.json_response(await replay_analysis.run(moves))

    async def retry_save(request):
        return web.json_response(await service.retry_save(request.match_info["game_id"]))

    async def live(request):
        socket = web.WebSocketResponse(heartbeat=30)
        await socket.prepare(request)
        sockets.add(socket)
        changed = service.subscribe()

        async def publish():
            last_id, offset = None, 0
            while True:
                frame = await service.next_snapshot(changed)
                game = frame["game"]
                if game and "moves" in game:
                    if last_id != game["game_id"]:
                        last_id, offset = game["game_id"], 0
                    moves = game["moves"]
                    game["offset"], game["moves"] = offset, moves[offset:]
                    offset = len(moves)
                await socket.send_json(frame)

        sender = asyncio.create_task(publish())
        try:
            async for _ in socket:
                pass
        finally:
            service.unsubscribe(changed)
            sockets.discard(socket)
            sender.cancel()
            with suppress(asyncio.CancelledError, ConnectionResetError):
                await sender
        return socket

    async def stop_sockets(app):
        await asyncio.gather(*(socket.close(code=1001) for socket in list(sockets)))

    def static_file(name):
        root = STATIC_DIR.resolve()
        path = (root / name).resolve()
        if path.parent != root or not path.is_file():
            raise web.HTTPNotFound()
        headers = {"Cache-Control": "no-cache"}
        if path.suffix == ".mjs":
            headers["Content-Type"] = "text/javascript; charset=utf-8"
        return web.FileResponse(path, headers=headers)

    async def index(request):
        return static_file("index.html")

    async def asset(request):
        return static_file(request.match_info["name"])

    app.on_shutdown.append(stop_sockets)
    app.add_routes([
        web.get("/", index),
        web.get("/static/{name}", asset),
        web.get("/api/players", players),
        web.get("/api/openings", openings),
        web.get("/api/tournaments", tournaments),
        web.post("/api/tournaments", create_tournament),
        web.get("/api/tournaments/{tournament_id}", tournament),
        web.delete("/api/tournaments/{tournament_id}", remove_history),
        web.post("/api/tournaments/{tournament_id}/stop", stop_tournament),
        web.post("/api/human-games", create_human_game),
        web.post("/api/human-games/{game_id}/move", human_action),
        web.get("/api/games/{game_id}", game),
        web.get("/api/experiments", experiments),
        web.post("/api/replay-analysis", analyze_replay),
        web.post("/api/games/{game_id}/retry-save", retry_save),
        web.get("/ws/live", live),
    ])
    return app
