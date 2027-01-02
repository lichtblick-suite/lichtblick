# `@lichtblick/message-path`

Parser and AST definitions for Lichtblick message paths and inline math expressions.

## Supported Syntax

### Topics, Fields, Slices & Filters
```text
/wheel.speed
/imu.ranges[0]
/imu.ranges[-1]
/diagnostics.status[:]{hardware_id=="motor_left"}.temperature
/scan.ranges[$start:$end]
```

### Inline Arithmetic & Precedence
All field references in an expression must come from the **same topic** and resolve to scalar numeric values (`int*`, `uint*`, `float*`, or `Time`).

From highest to lowest precedence:
1. **Parentheses & suffix calls**: `(...)`, `.abs()`, `.mul(3.6)`
2. **Exponentiation**: `**` (right-associative; binds tighter than unary `+/-`, so `-2 ** 3` evaluates as `-(2 ** 3) = -8`)
3. **Unary signs**: `+`, `-`
4. **Multiplication, division, modulo**: `*`, `/`, `%` (left-associative; `%` follows the sign of the divisor, so `-30 % 360 === 330`)
5. **Addition, subtraction**: `+`, `-` (left-associative; put whitespace before `-` after unquoted identifiers because `-` is valid inside topic/field names)

Examples:
```text
/wheel.speed * 3.6
/motor.commanded_speed - /motor.measured_speed
/motor.commanded_speed.abs() - /motor.measured_speed
/heading.degrees % 360
```

### Numeric Literals
- **Exact integers (`bigint`)**: decimal (`255`, `1_000_000`, no leading zeros), hex (`0xFF`), binary (`0b1111_1111`), octal (`0o377`).
- **Floating-point (`number`)**: decimal point (`3.6`, `.5`, `1.0`) or scientific notation (`1e-9`, `2.5E+3`).

### Math Functions
Callable as suffix methods (`/x.abs()`, `/x.mul(3.6)`), prefix calls (`abs(/motor.cmd - /motor.meas)`, `mul(/x, 3.6)`), or legacy `.@` modifiers (`/x.@abs`, `/x.@deg2rad`):

- **Scalar (`1` input)**: `abs`, `acos`, `asin`, `atan`, `ceil`, `cos`, `log`, `log1p`, `log2`, `log10`, `round`, `sign`, `sin`, `sqrt`, `tan`, `trunc`, `negative`, `degrees` (`rad2deg`), `radians` (`deg2rad`).
- **Operand (`2` inputs)**: `add(n)`, `sub(n)`, `mul(n)`, `div(n)`.
- **Time-series (Plot panel only, outermost position)**: `.derivative()` / `.@derivative`.

### Edge Cases & Precision
- **Missing or `null` fields**: Produce no output value for that message.
- **`NaN` & `±Infinity`**: Displayed directly in Raw Messages; rendered as line gaps in Plot.
- **`bigint` & 64-bit timestamps**: Integer `+`, `-`, `*`, `%`, and bounded non-negative `**` (exponent `<= 64` and `abs(base) <= 2^64 - 1`) preserve exact `bigint` values. Scaling `bigint` nanosecond timestamps (e.g. `/imu.stamp_ns.mul(1e-9)` or `/imu.stamp_ns / 1e9`) uses quotient + remainder arithmetic to preserve sub-microsecond float64 precision.
- **Scope boundary vs. User Scripts**: Message path expressions handle stateless, single-message inline transforms. Multi-topic joins, stateful filtering across messages, and synthetic custom schemas belong in **User Scripts**.
