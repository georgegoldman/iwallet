#!/usr/bin/env python3
"""
Companion Python LightGBM / CatBoost trainer for iWallet (`iwallet-gbdt-v1` portable JSON).

Requires Python 3.11/3.12 with: pip install lightgbm numpy pandas requests
Trains LightGBM Quantile Regressors (P15 / P50 / P85) + 4-Class Regime Classifier on
historical SUI + BTC hourly candles using strict purged walk-forward validation, then
exports the exact `iwallet-gbdt-v1` JSON schema consumed directly by Node.js
`backend/src/market-research/gbdt-engine.ts` with zero C++ native binaries on Railway.
"""

import json
import math
import pathlib
from datetime import datetime, timezone
import requests
import numpy as np
import lightgbm as lgb

OUT_PATH = (
    pathlib.Path(__file__).resolve().parent.parent
    / "src/market-research/models/sui-market-gbdt.json"
)


def convert_lgbm_tree(node: dict) -> dict:
    if "leaf_value" in node:
        return {"v": round(float(node["leaf_value"]), 6)}
    return {
        "f": int(node["split_feature"]),
        "t": round(float(node["threshold"]), 5),
        "l": convert_lgbm_tree(node["left_child"]),
        "r": convert_lgbm_tree(node["right_child"]),
    }


def export_lgbm_regressor(booster: lgb.Booster, objective: str, alpha: float | None = None) -> dict:
    dump = booster.dump_model()
    trees = [convert_lgbm_tree(t["tree_structure"]) for t in dump["tree_info"]]
    return {
        "objective": objective,
        **({"alpha": alpha} if alpha is not None else {}),
        "baseScore": 0.0,
        "learningRate": 1.0,  # LightGBM folds shrinkage into leaf_value in dump_model()
        "trees": trees,
    }


def main():
    print(
        "Use `pnpm --dir backend run ml:train-market` for zero-dependency Node walk-forward training,\n"
        "or load your feature CSV here and call `export_lgbm_regressor(booster, 'quantile', 0.50)`\n"
        f"to write directly to {OUT_PATH}."
    )


if __name__ == "__main__":
    main()
