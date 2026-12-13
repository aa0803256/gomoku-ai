"""在本机用两条独立 TCP 连接运行默认六局 VCF 开关对照。"""

import argparse
import asyncio
import json
import platform
import subprocess
import sys
from collections import Counter
from contextlib import ExitStack
from datetime import datetime
from pathlib import Path
from statistics import median
from time import monotonic, perf_counter


MODES = ('vcf-off', 'vcf-on')
OPENINGS = ('empty', 'balanced', 'diagonal')
TIMEOUT_MS = 2000
SEED = 41
DEPTH = 8


def write_json(path, content):
    with path.open('x', encoding='utf-8') as stream:
        json.dump(content, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


async def run(project, output):
    from aiohttp.test_utils import TestClient, TestServer
    from gomoku.arena import Arena
    from gomoku.board import Board
    from gomoku.bots.vcf import find_vcf
    from gomoku.service import TournamentService
    from gomoku.web import create_app

    def git(*arguments):
        return subprocess.check_output(['git', *arguments], cwd=project, text=True).strip()

    if git('status', '--porcelain'):
        raise SystemExit('Run from a clean Git checkout.')
    commit = git('rev-parse', 'HEAD')
    config = {'commit': commit, 'platform': platform.platform(), 'python': platform.python_version(),
              'time_limit_ms': TIMEOUT_MS, 'max_depth': DEPTH, 'base_seed': SEED, 'openings': OPENINGS,
              'commands': {mode: ['-B', '-m', 'gomoku.bots', '--algo', 'enhanced', '--depth', str(DEPTH),
                                  '--name', mode, *(['--vcf'] if mode == 'vcf-on' else [])]
                           for mode in MODES}}
    output.mkdir(exist_ok=False)
    write_json(output / 'run-config.json', config)
    arena = Arena()
    listener = await arena.listen('127.0.0.1', 0)
    port = listener.sockets[0].getsockname()[1]
    service = TournamentService(arena, output)
    web = TestClient(TestServer(create_app(service)))
    bots = []
    started = perf_counter()
    started_at = datetime.now().astimezone().isoformat()
    try:
        await web.start_server()
        async with web.ws_connect('/ws/live') as socket:
            with ExitStack() as stack:
                for name in MODES:
                    log = stack.enter_context((output / f'{name}.log').open('xb'))
                    bots.append(await asyncio.create_subprocess_exec(
                        sys.executable, *config['commands'][name], '--port', str(port), cwd=project,
                        stdout=log, stderr=subprocess.STDOUT))
            async with asyncio.timeout(12):
                while True:
                    snapshot = await socket.receive_json()
                    players = {player['name']: player['player_id'] for player in snapshot['players']
                               if player['online']}
                    if set(players) == set(MODES):
                        break
            options = {'player_ids': [players[mode] for mode in MODES], 'opening_ids': list(OPENINGS),
                       'timeout_ms': TIMEOUT_MS, 'base_seed': SEED}
            names = {player_id: mode for mode, player_id in players.items()}
            async with web.post('/api/tournaments', json=options) as response:
                if response.status != 201:
                    raise RuntimeError(await response.text())
                created = await response.json()
            print(f"Tournament {created['tournament_id']} started (2 TCP clients, 6 games).", flush=True)
            printed = set()
            async with asyncio.timeout(3000):
                while True:
                    snapshot = await socket.receive_json()
                    tournament = snapshot['tournament']
                    if not tournament or tournament['tournament_id'] != created['tournament_id']:
                        continue
                    for fixture in tournament['fixtures']:
                        if fixture['record_saved'] and fixture['game_id'] not in printed:
                            printed.add(fixture['game_id'])
                            result = fixture['result']
                            print(f"Game {fixture['sequence']}/6 {fixture['opening_id']}: "
                                  f"{names.get(result['winner'])} {result['reason']}", flush=True)
                    if tournament['status'] != 'RUNNING':
                        break
        finished_at = datetime.now().astimezone().isoformat()
        duration_s = round(perf_counter() - started, 3)
        assert tournament['status'] == 'COMPLETED', tournament['status']
        assert all(p['online'] for p in snapshot['players']) and len(snapshot['players']) == 2
        assert all(bot.returncode is None for bot in bots)
        pairs = Counter((row['opening_id'], row['black_id'], row['white_id'])
                        for row in tournament['fixtures'])
        assert pairs == Counter((opening, players[black], players[white])
                                for opening in OPENINGS for black, white in (MODES, MODES[::-1]))

        games = []
        move_times = {mode: [] for mode in MODES}
        by_color = {mode: {'black': Counter(), 'white': Counter()} for mode in MODES}
        for fixture in tournament['fixtures']:
            game_id = fixture['game_id']
            assert fixture['record_saved']
            async with web.get('/api/games/' + game_id) as response:
                assert response.status == 200
                record = await response.json()
            assert record == json.loads((output / 'games' / f'{game_id}.json').read_text(encoding='utf-8'))
            assert record['result'] == fixture['result'] and record['seeds'] == fixture['seeds']
            assert (record['opening_id'], record['timeout_ms']) == (fixture['opening_id'], TIMEOUT_MS)
            assert (record['black']['player_id'], record['white']['player_id']) == (
                fixture['black_id'], fixture['white_id'])
            assert record['initial_moves'] == next(row['initial_moves'] for row in tournament['openings']
                                                    if row['opening_id'] == record['opening_id'])
            black, white = names[fixture['black_id']], names[fixture['white_id']]
            board = Board.from_opening(record['initial_moves'])
            line = []
            proven = []
            for move in record['moves']:
                assert not line and board.empty_count
                assert (move['turn'], move['color']) == (board.turn, board.color)
                mode = (black, white)[board.color - 1]
                point = move['x'], move['y']
                assert board.legal(*point) and 0 <= move['elapsed_ms'] <= TIMEOUT_MS
                move_times[mode].append(move['elapsed_ms'])
                # 无深度不单独算作 VCF；另用同一个落点复证。
                if (mode == 'vcf-on' and 'depth' not in move.get('telemetry', {})
                        and find_vcf(board, board.color, monotonic() + 1) == point):
                    proven.append({'turn': move['turn'], 'move': point})
                board.play(*point, board.color)
                line = board.winning_line(*point)
            reason = record['result']['reason']
            winner = names.get(record['result']['winner'])
            if reason == 'FIVE':
                assert line and line == record['result']['winning_line']
                assert winner == (black, white)[record['moves'][-1]['color'] - 1]
            elif reason == 'BOARD_FULL':
                assert not line and not board.empty_count and winner is None
            else:
                assert not line and board.empty_count
            for mode, color in ((black, 'black'), (white, 'white')):
                outcome = 'draws' if reason == 'BOARD_FULL' else (
                    'no_contests' if winner is None else 'wins' if winner == mode else 'losses')
                by_color[mode][color][outcome] += 1
            games.append({'sequence': fixture['sequence'], 'game_id': game_id, 'opening': record['opening_id'],
                          'black': black, 'white': white, 'winner': winner, 'reason': reason,
                          'moves': len(record['moves']), 'reconfirmed_vcf_moves': proven})
        counts = ('wins', 'draws', 'losses', 'no_contests')
        standings = {names[row['player_id']]: {key: row[key] for key in counts}
                     for row in tournament['standings']}
        assert standings == {mode: {key: sum(by_color[mode][color][key] for color in ('black', 'white'))
                                    for key in counts} for mode in MODES}
        reasons = Counter(item['reason'] for item in games)
        result = {'config': config, 'started_at': started_at, 'finished_at': finished_at,
                  'duration_s': duration_s, 'tournament_id': created['tournament_id'], 'games': games,
                  'reasons': reasons, 'total_moves': sum(len(values) for values in move_times.values()),
                  'standings': standings, 'by_color': {mode: {color: {key: values[key] for key in counts}
                                                              for color, values in rows.items()}
                                                     for mode, rows in by_color.items()},
                  'referee_move_ms': {mode: {'count': len(values), 'median': median(values) if values else None,
                                              'max': max(values, default=None)}
                                      for mode, values in move_times.items()},
                  'all_six_records_replayed': True, 'all_clients_online_after_games': True}
        write_json(output / 'summary.json', result)
        print(json.dumps(result, ensure_ascii=True, indent=2), flush=True)
    finally:
        listener.close()
        await web.close()
        await service.close()
        await arena.close()
        await listener.wait_closed()
        for bot in bots:
            if bot.returncode is None:
                try:
                    await asyncio.wait_for(bot.wait(), 3)
                except TimeoutError:
                    bot.terminate()
                    await bot.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('project', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    project = args.project.resolve(strict=True)
    sys.path.insert(0, str(project))
    asyncio.run(run(project, args.output.resolve()))
