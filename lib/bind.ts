import { Just, type Maybe } from './maybe.ts';
import type { AnyParam, Param } from './param.ts';
import type { CLIRead, Symbol } from './read.ts';
import type { Rest } from './rest.ts';
import type { Result } from './result.ts';
import type { Word } from './tokenize.ts';
import type { TokenInput, Tokenizer, TokenRange } from './tokenizer.ts';
import type { AnyPhase, Issue, OutputOf, Path } from './types.ts';

export interface Binding<T> {
	readonly rest: Rest;
	readonly result: Result<T>;
}

export interface PhaseBinding {
	readonly rest: Rest;
	readonly model: Record<string, unknown>;
	readonly issues: Issue[];
	readonly valid: boolean;
}

export interface PhaseSegment {
	readonly range: TokenRange;
	readonly path: Path;
}

export function fromCLI<P extends Param<string, unknown, 'one'>>(options: {
	readonly param: P;
	readonly view: TokenInput<Symbol>;
	readonly rest: Rest;
}): Maybe<Binding<OutputOf<P['schema']>>> {
	const { param, view, rest } = options;
	return fromRead(param, param.cli.read(view), rest);
}

export function fromValues<P extends AnyParam>(options: {
	readonly param: P;
	readonly route: Path;
	readonly rest: Rest;
}): Maybe<Binding<OutputOf<P['schema']>>> {
	const { param, route, rest } = options;
	const claim = rest.values.claim({
		route,
		address: [param.name],
	});

	if (!claim.result.exists) {
		return { exists: false };
	}

	return {
		exists: true,
		value: {
			rest: {
				...rest,
				values: claim.rest,
			},
			result: validate(param, claim.result.value.value, [param.name]),
		},
	};
}

export function fromEnv<P extends AnyParam>(options: {
	readonly param: P;
	readonly route: Path;
	readonly rest: Rest;
}): Maybe<Binding<OutputOf<P['schema']>>> {
	const { param, route, rest } = options;
	const claim = rest.envs.claim({
		route,
		address: [param.name],
		key: param.env,
	});

	if (!claim.result.exists) {
		return { exists: false };
	}

	const value = claim.result.value.value;

	const candidates = param.cardinality === 'one' ? param.decode(value) : param.decode([value]);

	return {
		exists: true,
		value: {
			rest: {
				...rest,
				envs: claim.rest,
			},
			result: decode(param, value, candidates, [param.name]),
		},
	};
}

export function bindPhase(options: {
	readonly phase: AnyPhase;
	readonly segment: PhaseSegment;
	readonly rest: Rest;
}): PhaseBinding {
	const { phase, segment } = options;
	let rest = options.rest;
	const params = Object.values(phase.model.params) as AnyParam[];
	const pending = new Map(params.map((param) => [param.name, param]));
	const results = new Map<string, Result<unknown>>();

	function settle(param: AnyParam, binding: Binding<unknown>): void {
		rest = binding.rest;
		results.set(param.name, binding.result);
		pending.delete(param.name);
	}

	function accept(param: AnyParam, attempt: Maybe<Binding<unknown>>): void {
		if (!attempt.exists) {
			return;
		}

		settle(param, attempt.value);
	}

	const captures = new Map<string, Capture>();

	// Every pending reader proposes a claim against the same immutable view.
	// Commit the proposal beginning earliest in argv, then recompute the view.
	// This lets `--port 9000` outrank a positional claim on `9000` without
	// attaching binding-policy metadata to either reader.
	while (true) {
		const horizon = first(rest.tokens, segment.range);
		let offer:
			| {
					param: AnyParam;
					read: CLIRead;
					index: number;
			  }
			| undefined;

		for (const param of pending.values()) {
			const view = rest.tokens.view({
				range: segment.range,
				through: horizon?.index,
			});
			const read = param.cli.read(view);

			if (read.result.ok && !read.result.value.exists) {
				continue;
			}

			const index = earliest(read.claim.tokens);
			if (!offer || index < offer.index) {
				offer = { param, read, index };
			}
		}

		if (!offer) {
			break;
		}

		if (offer.param.cardinality === 'many') {
			rest = {
				...rest,
				tokens: offer.read.claim.rest,
			};

			const current = captures.get(offer.param.name) ?? {
				param: offer.param,
				values: [],
				issues: [],
				failed: false,
			};

			current.issues.push(...(offer.read.result.issues ?? []));

			if (offer.read.result.ok && offer.read.result.value.exists) {
				current.values.push(offer.read.result.value.value);
			} else {
				current.failed = true;
			}
			captures.set(offer.param.name, current);

			continue;
		}

		accept(offer.param, fromRead(offer.param, offer.read, rest));
	}

	// deal wil all multiple
	for (const capture of captures.values()) {
		if (capture.failed) {
			settle(capture.param, {
				rest,
				result: { ok: false, issues: capture.issues },
			});
		} else {
			const values = capture.values;

			const candidates: Maybe<unknown[]>[] = values.every(
				(value): value is string => typeof value === 'string',
			)
				? capture.param.decode(values)
				: [Just(values)];

			const result = merge(
				decode(capture.param, values, candidates, [capture.param.name]),
				capture.issues,
			);
			settle(capture.param, { result, rest });
		}
	}

	// Address sources have stable visibility once the route is known. They are
	// tried only after CLI has reached its fixed point so a provisional CLI miss
	// cannot let a lower-priority source settle the parameter too early.
	for (const source of [fromEnv, fromValues]) {
		for (const param of pending.values()) {
			accept(
				param,
				source({
					param,
					route: segment.path,
					rest,
				}),
			);
		}
	}

	// Only total absence reaches the schema as undefined. This is where required,
	// optional, and defaulting parameters diverge.
	for (const param of pending.values()) {
		results.set(param.name, validate(param, undefined, [param.name]));
	}

	const bindings: Record<string, unknown> = {};
	const issues: Issue[] = [];
	let valid = true;

	// Collect in declaration order, independent of the source or sweep that
	// settled each parameter.
	for (const param of params) {
		const result = results.get(param.name)!;
		issues.push(...(result.issues ?? []));
		if (result.ok) {
			bindings[param.name] = result.value;
		} else {
			valid = false;
		}
	}

	let model = {};
	for (const step of phase.model.steps) {
		const result = step(model, bindings);
		if (!result.ok) {
			valid = false;
			issues.push(...result.issues);
			break;
		} else {
			model = result.value;
		}
	}

	return { rest, model, issues, valid };
}

// oxlint-disable-next-line bombshell-dev/max-params -- Keep the existing internal call signature.
function fromRead<P extends Param<string, unknown, 'one'>>(
	param: P,
	read: CLIRead,
	rest: Rest,
): Maybe<Binding<OutputOf<P['schema']>>> {
	const path = [param.name];

	if (!read.result.ok) {
		return {
			exists: true,
			value: {
				rest: {
					...rest,
					tokens: read.claim.rest,
				},
				result: read.result,
			},
		};
	}

	if (!read.result.value.exists) {
		return { exists: false };
	}

	const value = read.result.value.value;

	const candidates = typeof value === 'string' ? param.decode(value) : [Just(value)];
	const result = merge(decode(param, value, candidates, path), read.result.issues);

	return {
		exists: true,
		value: {
			rest: {
				...rest,
				tokens: read.claim.rest,
			},
			result,
		},
	};
}

// oxlint-disable-next-line bombshell-dev/max-params -- Keep the existing internal call signature.
function decode<P extends AnyParam>(
	param: P,
	value: unknown,
	candidates: Maybe<unknown>[],
	path: string[],
): Result<OutputOf<P['schema']>> {
	if (candidates.length === 0) {
		return {
			ok: false,
			issues: [
				{
					message: `unable to decode ${JSON.stringify(value)}`,
					path,
				},
			],
		};
	}

	let issues: readonly Issue[] | undefined;

	const values = candidates.flatMap((candidate) => (candidate.exists ? [candidate.value] : []));

	for (const candidate of values) {
		const result = validate(param, candidate, path);
		if (result.ok) {
			return result;
		}
		issues = issues ?? result.issues;
	}

	return {
		ok: false,
		issues: issues ?? [],
	};
}

// oxlint-disable-next-line bombshell-dev/max-params -- Keep the existing internal call signature.
function validate<P extends AnyParam>(
	param: P,
	value: unknown,
	path: string[],
): Result<OutputOf<P['schema']>> {
	const validated = param.schema['~standard'].validate(value);
	if (validated instanceof Promise) {
		return {
			ok: false,
			issues: [
				{
					message: `async schemas are not allowed`,
					path,
				},
			],
		};
	}

	if (validated.issues) {
		return {
			ok: false,
			issues: validated.issues.map((issue) => ({
				...issue,
				message: issue.message,
				path,
			})),
		};
	}

	return {
		ok: true,
		issues: [],
		value: validated.value,
	};
}

function merge<T>(result: Result<T>, issues: readonly Issue[] | undefined): Result<T> {
	if (!issues || issues.length === 0) {
		return result;
	}

	return {
		...result,
		issues: [...issues, ...(result.issues ?? [])],
	};
}

function first(tokens: Tokenizer<Symbol>, range: TokenRange): Word | undefined {
	for (const token of tokens.view({ range })) {
		if (token.type === 'word') {
			return token;
		}
	}
}

function earliest(tokens: readonly Symbol[]): number {
	let first = Infinity;

	for (const token of tokens) {
		first = Math.min(first, token.index);
	}

	return first;
}

interface Capture {
	param: Param<string, unknown, 'many'>;
	values: (string | boolean)[];
	issues: Issue[];
	failed: boolean;
}
