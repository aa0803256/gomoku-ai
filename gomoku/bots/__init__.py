"""In-process engine factory for independent Gomoku player clients."""

from .alphabeta import AlphaBeta, EnhancedAlphaBeta
from .candidates import CandidateOptions, DEFAULT_RESERVE
from .common import CANDIDATE_LIMIT
from .cpp_engine import CppEnhancedAlphaBeta
from .greedy import Greedy
from .mcts import EXPANSION_POLICIES, HEURISTIC_SAMPLE_SIZE, MCTS, MCTSOptions


ALGORITHMS = ('greedy', 'mcts', 'alphabeta', 'enhanced', 'cpp_enhanced')
PROFILES = ('baseline', 'correctness', 'tactical')
CANDIDATE_POLICIES = ('ranked', 'protected')


def create_engine(algorithm, *, depth=None, simulations=None, vcf=False,
                  ordering=None, rollout='random', pvs=False, profile='baseline',
                  candidate_policy=None, candidate_radius=None, candidate_limit=None,
                  reserve_limit=None, composite_scoring=None, reply_check=None,
                  candidate_scope=None, expansion=None, rollout_plies=None, rollout_sample=None,
                  rollout_cutoff=None, vcf_attacks=None, vcf_ms=None, root_proof=False, guard="off", opponent_vcf=False, fast_order=False, adaptive=False):
    if profile not in PROFILES:
        raise ValueError(f"未知算法配置：{profile}")
    tactical = profile == 'tactical'
    correctness = profile != 'baseline'
    if guard not in ("off","static","dynamic") or ((guard != "off" or opponent_vcf) and
            (not correctness or algorithm not in ("greedy","mcts"))):
        raise ValueError("invalid guard profile")
    if (fast_order or adaptive) and algorithm != "mcts":
        raise ValueError("MCTS only")
    extra = dict(guard=guard, opponent_vcf=opponent_vcf)
    if correctness and algorithm == 'cpp_enhanced':
        raise ValueError("correctness 和 tactical 配置适用于 Python 选手")
    if ordering is None:
        ordering = 'jump' if tactical else 'contiguous'
    if ordering not in ('contiguous', 'jump'):
        raise ValueError(f"未知候选排序方式：{ordering}")
    if rollout not in ('random', 'heuristic'):
        raise ValueError(f"未知 MCTS 模拟策略：{rollout}")
    if rollout != 'random' and algorithm != 'mcts':
        raise ValueError("--rollout 只适用于 mcts 选手")
    if vcf and algorithm not in ('enhanced', 'cpp_enhanced') and not (algorithm == 'mcts' and correctness):
        raise ValueError("--vcf 适用于增强 Alpha-Beta 或 correctness/tactical MCTS")
    if pvs and algorithm != 'cpp_enhanced':
        raise ValueError("--pvs 只适用于 cpp_enhanced 选手")
    if depth is not None and (algorithm not in ('alphabeta', 'enhanced', 'cpp_enhanced') or depth < 1):
        raise ValueError("搜索深度只适用于 α–β 选手，且至少为 1")
    if simulations is not None and (algorithm != 'mcts' or simulations < 1):
        raise ValueError("模拟次数只适用于 MCTS 选手，且至少为 1")
    custom = any(v is not None for v in (candidate_policy, candidate_radius, candidate_limit,
                                         reserve_limit, composite_scoring, reply_check))
    if custom and not correctness:
        raise ValueError("候选增强参数需要 correctness 或 tactical 配置")
    if candidate_policy is not None and candidate_policy not in CANDIDATE_POLICIES:
        raise ValueError("候选策略应为 ranked 或 protected")
    for value, low, high, label in ((candidate_radius, 1, 3, "候选半径"),
                                     (candidate_limit, 1, 32, "候选上限"),
                                     (reserve_limit, 0, 12, "保留配额")):
        if value is not None and (type(value) is not int or not low <= value <= high):
            raise ValueError(f"{label}应为 {low} 到 {high} 之间的整数")
    if reply_check and algorithm != 'greedy':
        raise ValueError("立即应手核验只适用于 Greedy")
    mcts_custom = root_proof or any(v is not None for v in (
        candidate_scope, expansion, rollout_plies, rollout_sample, rollout_cutoff, vcf_attacks, vcf_ms))
    if mcts_custom and (algorithm != 'mcts' or not correctness):
        raise ValueError("MCTS 战术开关需要 correctness 或 tactical MCTS")
    if candidate_scope is not None and candidate_scope not in ('root', 'tree'):
        raise ValueError("候选作用域应为 root 或 tree")
    if expansion is not None and expansion not in EXPANSION_POLICIES:
        raise ValueError("未知的 MCTS 扩展顺序")
    if rollout_cutoff is not None and rollout_cutoff not in ('auto', 'neutral', 'static'):
        raise ValueError("未知的模拟截断估值方式")
    if rollout_sample is not None and rollout != "heuristic":
        raise ValueError("候选抽样数量只用于 heuristic 模拟")
    if (vcf_attacks is not None or vcf_ms is not None) and not vcf:
        raise ValueError("VCF 步数和预算需要 --vcf")
    for value, high, label in ((rollout_plies, 48, "模拟步数"), (rollout_sample, 24, "抽样数量"),
                               (vcf_attacks, 6, "VCF 攻击步数"), (vcf_ms, 200, "VCF 毫秒上限")):
        if value is not None and (type(value) is not int or not 1 <= value <= high):
            raise ValueError(f"{label}应为 1 到 {high} 之间的整数")
    settings = None
    if tactical or custom:
        greedy_default = tactical and algorithm == 'greedy'
        settings = CandidateOptions(
            radius=2 if candidate_radius is None else candidate_radius,
            limit=CANDIDATE_LIMIT if candidate_limit is None else candidate_limit,
            reserve=DEFAULT_RESERVE if reserve_limit is None else reserve_limit,
            protected=tactical if candidate_policy is None else candidate_policy == 'protected',
            composite=greedy_default if composite_scoring is None else composite_scoring,
            replies=greedy_default if reply_check is None else reply_check,
        )
    jump_ordering = ordering == 'jump'
    if algorithm == 'greedy':
        return Greedy(**extra, jump_ordering=jump_ordering, correctness=correctness, candidate_options=settings)
    if algorithm == 'mcts':
        if root_proof and not (settings and settings.protected):
            raise ValueError("双胜点直接求解需要 protected 候选策略")
        search = MCTSOptions(candidate_scope=candidate_scope or 'tree', expansion=expansion or 'random',
                             rollout_plies=rollout_plies, rollout_sample=rollout_sample or HEURISTIC_SAMPLE_SIZE,
                             rollout_cutoff=rollout_cutoff or 'auto', vcf=vcf,
                             vcf_attacks=vcf_attacks or 5, vcf_ms=vcf_ms or 100, root_proof=root_proof)
        return MCTS(simulations, **extra, fast_order=fast_order, adaptive=adaptive, jump_ordering=jump_ordering, rollout=rollout, correctness=correctness,
                    candidate_options=settings, search_options=search)
    if algorithm == 'alphabeta':
        return AlphaBeta(3 if depth is None else depth, jump_ordering=jump_ordering,
                         correctness=correctness, candidate_options=settings)
    if algorithm == 'enhanced':
        return EnhancedAlphaBeta(8 if depth is None else depth, vcf=vcf,
                                 jump_ordering=jump_ordering, correctness=correctness, candidate_options=settings)
    if algorithm == 'cpp_enhanced':
        return CppEnhancedAlphaBeta(12 if depth is None else depth, vcf=vcf,
                                    jump_ordering=jump_ordering, pvs=pvs)
    raise ValueError(f"未知算法：{algorithm}")


def engine_config(engine, profile, telemetry_mode):
    policy = getattr(engine, "candidate_options", None)
    config = {
        "profile": profile,
        "depth": getattr(engine, "depth", None),
        "simulations": getattr(engine, "simulations", None),
        "ordering": "jump" if engine.jump_ordering else "contiguous",
        "rollout": getattr(engine, "rollout", None),
        "vcf": getattr(engine, "vcf", False),
        "pvs": getattr(engine, "pvs", False),
        "candidate_policy": "protected" if policy is not None and policy.protected else "ranked",
        "candidate_radius": policy.radius if policy is not None else 2,
        "candidate_limit": policy.limit if policy is not None else 1 if isinstance(engine, Greedy) else CANDIDATE_LIMIT,
        "reserve_limit": policy.reserve if policy is not None and policy.protected else 0,
        "composite_scoring": bool(policy and policy.composite),
        "reply_check": bool(policy and policy.replies),
        "telemetry": telemetry_mode,
    }
    if isinstance(engine, MCTS):
        options = engine.search_options
        config.update(candidate_scope=options.candidate_scope, expansion=options.expansion,
                      rollout_plies=options.rollout_plies or (12 if engine.rollout == "heuristic" else 24),
                      rollout_sample=options.rollout_sample if engine.rollout == "heuristic" else None,
                      rollout_cutoff=("static" if engine.rollout == "heuristic" else "neutral")
                      if options.rollout_cutoff == "auto" else options.rollout_cutoff,
                      vcf_attacks=options.vcf_attacks if options.vcf else None,
                      vcf_ms=options.vcf_ms if options.vcf else None, root_proof=options.root_proof)
    for key in ("guard","opponent_vcf","fast_order","adaptive"):
        value = getattr(engine,key,None)
        if value and value != "off":
            config[key] = value
    return config
