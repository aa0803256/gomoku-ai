"""Factorial root VCF ablation with identical playout options."""
from mcts_ablation import CONFIGS, ROOT, fixtures, observe, save


def main():
    config = CONFIGS["M8"]
    groups = {
        "neither": dict(vcf=False, opponent_vcf=False),
        "own": dict(vcf=True, opponent_vcf=False),
        "opponent": dict(vcf=False, opponent_vcf=True),
        "both": dict(vcf=True, opponent_vcf=True),
    }
    CONFIGS.update({name: {**config, **flags} for name, flags in groups.items()})
    positions = fixtures()
    rows = [
        observe(position, group, seed, cap, budget)
        for cap, budget in ((96, 3000), (None, 250))
        for position in positions
        for seed in (113, 7039)
        for group in groups
    ]
    save(ROOT / "docs/experiments/stage4/vcf-factorial.json",
         {"options": {name: CONFIGS[name] for name in groups}, "rows": rows})


if __name__ == "__main__":
    main()
