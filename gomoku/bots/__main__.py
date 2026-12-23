"""Run one Gomoku algorithm as a standalone TCP player."""

import argparse
import asyncio
import logging

from ..protocol import ProtocolError
from . import ALGORITHMS, CANDIDATE_POLICIES, PROFILES
from .client import run_client
from .mcts import EXPANSION_POLICIES


def main(argv=None):
    parser = argparse.ArgumentParser(description="让独立 AI 选手接入五子棋裁判")
    parser.add_argument('--algo', choices=ALGORITHMS, required=True, help="选手搜索算法")
    parser.add_argument('--profile', choices=PROFILES, default='baseline',
                        help="baseline 基线，correctness 修复版，tactical 战术候选增强版")
    parser.add_argument('--host', default='127.0.0.1', help="裁判 TCP 地址")
    parser.add_argument('--port', default=8765, type=int, help="裁判 TCP 端口")
    parser.add_argument('--name', help="赛事中显示的名称，默认使用算法名称")
    parser.add_argument('--depth', type=int, help="α–β 固定深度或增强版最大深度")
    parser.add_argument('--simulations', type=int, help="MCTS 单步最多完成的模拟次数")
    parser.add_argument("--guard", choices=("off","static","dynamic"), default="off")
    for flag in ("opponent-vcf","adaptive","fast-order"):
        parser.add_argument("--"+flag, action="store_true")
    parser.add_argument('--vcf', action='store_true', help="启用增强版的限时 VCF 搜索")
    parser.add_argument('--ordering', choices=('contiguous', 'jump'),
                        help="候选排序（tactical 默认 jump，其余默认 contiguous）")
    parser.add_argument('--candidate-policy', choices=CANDIDATE_POLICIES)
    parser.add_argument('--candidate-radius', type=int, choices=(1, 2, 3))
    parser.add_argument('--candidate-limit', type=int, metavar="1–32")
    parser.add_argument('--reserve-limit', type=int, metavar="0–12")
    parser.add_argument('--candidate-scope', choices=('root', 'tree'))
    parser.add_argument('--expansion', choices=EXPANSION_POLICIES)
    parser.add_argument('--rollout-plies', type=int)
    parser.add_argument('--rollout-sample', type=int)
    parser.add_argument('--rollout-cutoff', choices=('auto', 'neutral', 'static'))
    parser.add_argument('--vcf-attacks', type=int)
    parser.add_argument('--vcf-ms', type=int)
    parser.add_argument('--root-proof', action='store_true')
    parser.add_argument('--composite-scoring', action=argparse.BooleanOptionalAction, default=None)
    parser.add_argument('--reply-check', action=argparse.BooleanOptionalAction, default=None)
    parser.add_argument('--rollout', choices=('random', 'heuristic'), default='random',
                        help="MCTS 模拟策略（默认 random，可选 heuristic 增量威胁与估值截断）")
    parser.add_argument('--pvs', action='store_true',
                        help="在 cpp_enhanced 中启用主变搜索（PVS），默认关闭")
    parser.add_argument("--telemetry", choices=("off", "basic", "full"), default="basic")
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65_535:
        parser.error("TCP 端口应为 1～65,535")
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    try:
        asyncio.run(run_client(args.host, args.port, args.name or args.algo, args.algo,
                               guard=args.guard, opponent_vcf=args.opponent_vcf, fast_order=args.fast_order,
                               adaptive=args.adaptive, depth=args.depth, simulations=args.simulations, vcf=args.vcf,
                               ordering=args.ordering, rollout=args.rollout, pvs=args.pvs,
                               telemetry_mode=args.telemetry, profile=args.profile,
                               candidate_policy=args.candidate_policy, candidate_radius=args.candidate_radius,
                               candidate_limit=args.candidate_limit, reserve_limit=args.reserve_limit,
                               composite_scoring=args.composite_scoring, reply_check=args.reply_check,
                               candidate_scope=args.candidate_scope, expansion=args.expansion,
                               rollout_plies=args.rollout_plies, rollout_sample=args.rollout_sample,
                               rollout_cutoff=args.rollout_cutoff, vcf_attacks=args.vcf_attacks,
                               vcf_ms=args.vcf_ms, root_proof=args.root_proof))
    except (OSError, ProtocolError, asyncio.IncompleteReadError) as error:
        logging.error("选手连接结束：%s", error)
        return 1
    except ValueError as error:
        parser.error(str(error))
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
