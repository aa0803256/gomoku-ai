"""In-process engine factory for independent Gomoku player clients."""

from .alphabeta import AlphaBeta, EnhancedAlphaBeta
from .greedy import Greedy
from .mcts import MCTS


ALGORITHMS = ('greedy', 'mcts', 'alphabeta', 'enhanced')


def create_engine(algorithm, *, depth=None, simulations=None, vcf=False,
                  ordering='contiguous', rollout='random'):
    if ordering not in ('contiguous', 'jump'):
        raise ValueError(f"未知候选排序方式：{ordering}")
    if rollout not in ('random', 'heuristic'):
        raise ValueError(f"未知 MCTS 模拟策略：{rollout}")
    if rollout != 'random' and algorithm != 'mcts':
        raise ValueError("--rollout 只适用于 mcts 选手")
    if vcf and algorithm != 'enhanced':
        raise ValueError("--vcf 只适用于 enhanced 选手")
    if depth is not None and (algorithm not in ('alphabeta', 'enhanced') or depth < 1):
        raise ValueError("搜索深度只适用于 α–β 选手，且至少为 1")
    if simulations is not None and (algorithm != 'mcts' or simulations < 1):
        raise ValueError("模拟次数只适用于 MCTS 选手，且至少为 1")
    jump_ordering = ordering == 'jump'
    if algorithm == 'greedy':
        return Greedy(jump_ordering=jump_ordering)
    if algorithm == 'mcts':
        return MCTS(simulations, jump_ordering=jump_ordering, rollout=rollout)
    if algorithm == 'alphabeta':
        return AlphaBeta(3 if depth is None else depth, jump_ordering=jump_ordering)
    if algorithm == 'enhanced':
        return EnhancedAlphaBeta(8 if depth is None else depth, vcf=vcf, jump_ordering=jump_ordering)
    raise ValueError(f"未知算法：{algorithm}")
