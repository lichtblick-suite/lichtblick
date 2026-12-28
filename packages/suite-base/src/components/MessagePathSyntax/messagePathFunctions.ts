// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ArithmeticOperator,
  OperandMathFunctionName,
  ScalarMathFunctionName,
} from "@lichtblick/message-path";

export type NumericValue = number | bigint;

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_EXACT_POW_BASE = 0xffff_ffff_ffff_ffffn;
const MAX_EXACT_POW_EXP = 64n;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function divBigIntBySafeInt(n: bigint, divisor: number): number {
  const b = BigInt(divisor);
  const q = n / b;
  const r = n % b;
  if (q >= MIN_SAFE_BIGINT && q <= MAX_SAFE_BIGINT) {
    return Number(q) + Number(r) / divisor;
  }
  return Number(n) / divisor;
}

function mulBigIntByFloat(n: bigint, factor: number): number {
  if (factor !== 0 && Number.isFinite(factor) && Math.abs(factor) < 1) {
    const inv = Math.round(1 / factor);
    if (Number.isSafeInteger(inv) && inv !== 0 && 1 / inv === factor) {
      return divBigIntBySafeInt(n, inv);
    }
  }
  return Number(n) * factor;
}

function evalAdd(a: NumericValue, b: NumericValue): NumericValue {
  if (typeof a === "number" && typeof b === "number") {
    return a + b;
  }
  if (typeof a === "bigint" && typeof b === "bigint") {
    return a + b;
  }
  return Number(a) + Number(b);
}

function evalSub(a: NumericValue, b: NumericValue): NumericValue {
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  if (typeof a === "bigint" && typeof b === "bigint") {
    return a - b;
  }
  return Number(a) - Number(b);
}

function evalMul(a: NumericValue, b: NumericValue): NumericValue {
  if (typeof a === "number" && typeof b === "number") {
    return a * b;
  }
  if (typeof a === "bigint" && typeof b === "bigint") {
    return a * b;
  }
  if (typeof a === "bigint" && typeof b === "number") {
    return mulBigIntByFloat(a, b);
  }
  return mulBigIntByFloat(b as bigint, a as number);
}

function evalDiv(a: NumericValue, b: NumericValue): number {
  if (typeof a === "number" && typeof b === "number") {
    return a / b;
  }
  if (typeof a === "bigint" && typeof b === "bigint") {
    if (b === 0n) {
      return a === 0n ? Number.NaN : a > 0n ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    }
    const q = a / b;
    const r = a % b;
    if (
      q >= MIN_SAFE_BIGINT &&
      q <= MAX_SAFE_BIGINT &&
      b >= MIN_SAFE_BIGINT &&
      b <= MAX_SAFE_BIGINT
    ) {
      return Number(q) + Number(r) / Number(b);
    }
    return Number(a) / Number(b);
  }
  if (typeof a === "bigint" && typeof b === "number" && Number.isSafeInteger(b) && b !== 0) {
    return divBigIntBySafeInt(a, b);
  }
  return Number(a) / Number(b);
}

function evalMod(a: NumericValue, b: NumericValue): NumericValue {
  if (typeof a === "bigint" && typeof b === "bigint") {
    if (b === 0n) {
      return Number.NaN;
    }
    const rem = a % b;
    return rem !== 0n && rem < 0n !== b < 0n ? rem + b : rem;
  }
  const numA = Number(a);
  const numB = Number(b);
  if (numB === 0 || Number.isNaN(numA) || Number.isNaN(numB) || !Number.isFinite(numA)) {
    return Number.NaN;
  }
  const rem = numA % numB;
  const mod = rem !== 0 && rem < 0 !== numB < 0 ? rem + numB : rem;
  return mod === 0 ? 0 : mod;
}

function evalPow(a: NumericValue, b: NumericValue): NumericValue {
  if (typeof a === "number" && typeof b === "number") {
    return a ** b;
  }
  if (typeof a === "bigint" && typeof b === "bigint") {
    if (b < 0n) {
      return Number(a) ** Number(b);
    }
    if (b === 0n || a === 1n) {
      return 1n;
    }
    if (a === 0n) {
      return 0n;
    }
    if (a === -1n) {
      return (b & 1n) === 0n ? 1n : -1n;
    }
    const absA = a < 0n ? -a : a;
    if (b <= MAX_EXACT_POW_EXP && absA <= MAX_EXACT_POW_BASE) {
      return a ** b;
    }
    return Number(a) ** Number(b);
  }
  return Number(a) ** Number(b);
}

export const BINARY_OPERATORS: Readonly<
  Record<ArithmeticOperator, (a: NumericValue, b: NumericValue) => NumericValue>
> = Object.freeze({
  "+": evalAdd,
  "-": evalSub,
  "*": evalMul,
  "/": evalDiv,
  "%": evalMod,
  "**": evalPow,
});

export const SCALAR_MATH_FUNCTIONS: Readonly<
  Record<ScalarMathFunctionName, (value: NumericValue) => NumericValue>
> = Object.freeze({
  abs: (v) => (typeof v === "bigint" ? (v < 0n ? -v : v) : Math.abs(v)),
  acos: (v) => Math.acos(Number(v)),
  asin: (v) => Math.asin(Number(v)),
  atan: (v) => Math.atan(Number(v)),
  ceil: (v) => (typeof v === "bigint" ? v : Math.ceil(v)),
  cos: (v) => Math.cos(Number(v)),
  log: (v) => Math.log(Number(v)),
  log1p: (v) => Math.log1p(Number(v)),
  log2: (v) => Math.log2(Number(v)),
  log10: (v) => Math.log10(Number(v)),
  round: (v) => (typeof v === "bigint" ? v : Math.round(v)),
  sign: (v) => (typeof v === "bigint" ? (v < 0n ? -1 : v > 0n ? 1 : 0) : Math.sign(v)),
  sin: (v) => Math.sin(Number(v)),
  sqrt: (v) => Math.sqrt(Number(v)),
  tan: (v) => Math.tan(Number(v)),
  trunc: (v) => (typeof v === "bigint" ? v : Math.trunc(v)),
  negative: (v) => (typeof v === "bigint" ? -v : -v),
  degrees: (v) => Number(v) * RAD_TO_DEG,
  rad2deg: (v) => Number(v) * RAD_TO_DEG,
  radians: (v) => Number(v) * DEG_TO_RAD,
  deg2rad: (v) => Number(v) * DEG_TO_RAD,
});

export const OPERAND_MATH_FUNCTIONS: Readonly<
  Record<OperandMathFunctionName, (a: NumericValue, b: NumericValue) => NumericValue>
> = Object.freeze({
  add: evalAdd,
  sub: evalSub,
  mul: evalMul,
  div: evalDiv,
});
