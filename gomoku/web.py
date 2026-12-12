"""Local tournament dashboard and coalesced live updates."""

import asyncio
from contextlib import suppress
from pathlib import Path

from aiohttp import web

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

    async def players(request):
        return web.json_response(service.arena.players())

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

    async def game(request):
        game_id = request.match_info["game_id"]
        item = await asyncio.to_thread(service.records.load_game, game_id)
        if item is None:
            raise ServiceError(404, "GAME_NOT_FOUND", "未找到已保存的棋谱。")
        return web.json_response(item)

    async def retry_save(request):
        return web.json_response(await service.retry_save(request.match_info["game_id"]))

    async def live(request):
        socket = web.WebSocketResponse(heartbeat=30)
        await socket.prepare(request)
        sockets.add(socket)
        changed = service.subscribe()

        async def publish():
            while True:
                await changed.wait()
                changed.clear()
                await socket.send_json(service.snapshot())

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
        headers = {"Content-Type": "text/javascript; charset=utf-8"} if path.suffix == ".mjs" else None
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
        web.post("/api/tournaments/{tournament_id}/stop", stop_tournament),
        web.post("/api/human-games", create_human_game),
        web.post("/api/human-games/{game_id}/move", human_action),
        web.get("/api/games/{game_id}", game),
        web.post("/api/games/{game_id}/retry-save", retry_save),
        web.get("/ws/live", live),
    ])
    return app
