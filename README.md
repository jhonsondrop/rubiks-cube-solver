# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jhonsondrop/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/jhonsondrop/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A fast two-phase Rubik's Cube solver that answers a set of ten scrambled
cubes with short half-turn-metric solutions.

Entry for make.fun's "Build the best Rubik's Cube solver, 29 November 2026"
bounty (`rubiks-cube-solver-01-run-20261129`).

The solver is a two-phase (Kociemba) search written from scratch in one
file, `main.ts`:

- Move and pruning tables are generated at startup from the cubie model
  (twist, flip and UD-slice coordinates for phase 1, including a combined
  twist x flip table; corner, UD-edge and slice-edge permutations for
  phase 2, plus an exact phase-2 distance table to depth 7).
- Phase 1 is enumerated at increasing depth in heuristic move order,
  pruned also by the exact corner-permutation distance; finishes are
  handed to a phase-2 search bounded by the best total length so far,
  best phase-2 bound first, with failures memoised.
- Six views of each cube are tried (three slice axes, each also inverted)
  sharing one incumbent bound, plus spin views about the UD axis in the
  final rounds. Each view search reserves part of its node budget for
  phase-2 processing, so finishes found just before the budget runs out
  still get solved. Completed phase-1 depths are remembered per view, so
  later passes resume instead of re-enumerating. Later passes spend the
  remaining budget on the weakest solutions, ending with a deeper
  phase-1 search (depth up to 14) under a global node cap.
- All search limits are node budgets, never the wall clock, so two runs on
  the same set write identical bytes.

Practice result with the official checker: score 798.899 (house baseline
564.967), average 17.1 moves over the ten practice cubes.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<practice/input> MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) for every instance
and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`).

---

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards
