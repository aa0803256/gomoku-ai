"""Run one Gomoku algorithm as a standalone TCP player."""

import argparse
import asyncio
import logging

from ..protocol import ProtocolError
from . import ALGORITHMS
from .client import run_client


def main(argv=None):
    parser = argparse.ArgumentParser(description="让独立 AI 选手接入五子棋裁判")
    parser.add_argument('--algo', choices=ALGORITHMS, required=True, help="选手搜索算法")
    parser.add_argument('--host', default='127.0.0.1', help="裁判 TCP 地址")
    parser.add_argument('--port', default=8765, type=int, help="裁判 TCP 端口")
    parser.add_argument('--name', help="赛事中显示的名称，默认使用算法名称")
    parser.add_argument('--depth', type=int, help="α–β 固定深度或增强版最大深度")
    parser.add_argument('--simulations', type=int, help="MCTS 单步最多完成的模拟次数")
    parser.add_argument('--vcf', action='store_true', help="启用增强版的限时 VCF 搜索")
    parser.add_argument('--ordering', choices=('contiguous', 'jump'), default='contiguous',
                        help="候选点排序模式（默认 contiguous，可选 jump 识别跳棋型）")
    parser.add_argument('--rollout', choices=('random', 'heuristic'), default='random',
                        help="MCTS 模拟策略（默认 random，可选 heuristic 增量威胁与估值截断）")
    parser.add_argument('--pvs', action='store_true',
                        help="在 cpp_enhanced 中启用主变搜索（PVS），默认关闭")
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65_535:
        parser.error("TCP 端口应为 1～65,535")
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    try:
        asyncio.run(run_client(args.host, args.port, args.name or args.algo, args.algo,
                               depth=args.depth, simulations=args.simulations, vcf=args.vcf,
                               ordering=args.ordering, rollout=args.rollout, pvs=args.pvs))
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
