import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { type Binding, bindPhase, fromCLI } from '../lib/bind.ts';
import { name } from '../lib/definition.ts';
import { Envs } from '../lib/env.ts';
import type { Maybe } from '../lib/maybe.ts';
import { type AnyParam, param, schema } from '../lib/param.ts';
import { cli, type Symbol } from '../lib/read.ts';
import type { Rest } from '../lib/rest.ts';
import { tokenize } from '../lib/tokenize.ts';
import { Tokenizer } from '../lib/tokenizer.ts';
import { Values } from '../lib/values.ts';

describe('binding', () => {
	describe('absence', () => {
		it('validates undefined after every source is absent', () => {
			const port = param(name('port'), schema(z.number()));
			const result = bindPhase({
				phase: phase({ port }),
				segment: segment(),
				rest: state([]),
			});

			expect(result).toMatchObject({
				valid: false,
				issues: [{ path: ['port'] }],
			});
		});

		it('lets an optional schema accept an absent value', () => {
			const port = param(name('port'), schema(z.number().optional()));
			const result = bindPhase({
				phase: phase({ port }),
				segment: segment(),
				rest: state([]),
			});

			expect(result).toMatchObject({
				valid: true,
				model: { port: undefined },
				issues: [],
			});
		});

		it('lets a defaulting schema produce a value from absence', () => {
			const port = param(name('port'), schema(z.number().default(9000)));
			const result = bindPhase({
				phase: phase({ port }),
				segment: segment(),
				rest: state([]),
			});

			expect(result).toMatchObject({
				valid: true,
				model: { port: 9000 },
				issues: [],
			});
		});

		it('represents a source miss without validating undefined', () => {
			const rest = state([]);
			const attempt = fromCLI({
				param: param(name('port'), schema(z.number())),
				view: rest.tokens,
				rest,
			});

			expect(attempt).toEqual({ exists: false });
		});
	});

	describe('candidates', () => {
		it('tries a later decoding after an earlier one fails validation', () => {
			const rest = state(['--digits', '0012']);
			const attempt = fromCLI({
				param: param(name('digits'), cli(['--digits']), schema(z.string())),
				view: rest.tokens,
				rest,
			});

			expectType<Equal<typeof attempt, Maybe<Binding<string>>>>(true);
			expect(attempt).toMatchObject({
				exists: true,
				value: {
					result: {
						ok: true,
						value: '0012',
						issues: [],
					},
				},
			});
		});
	});

	describe('failed reads', () => {
		it('continues from the remainder of a claimed invalid read', () => {
			const input = state(['--port', '--verbose']);
			const attempt = fromCLI({
				param: param(name('port'), cli(['--port']), schema(z.number())),
				view: input.tokens,
				rest: input,
			});

			assertAttempt(attempt);
			expect(attempt.value.result).toMatchObject({
				ok: false,
				issues: [{ message: '--port requires a value' }],
			});
			expect(texts(attempt.value.rest.tokens)).toEqual(['--verbose']);
		});
	});

	it('preserves issues from a successful read', () => {
		const base = param(name('port'), cli(['--port']), schema(z.number()));
		const read = base.cli.read;
		const port = {
			...base,
			cli: {
				...base.cli,
				read(tokens: Parameters<typeof read>[0]) {
					const capture = read(tokens);
					return capture.result.ok
						? {
								...capture,
								result: {
									...capture.result,
									issues: [{ message: '--port is deprecated' }],
								},
							}
						: capture;
				},
			},
		};
		const result = bindPhase({
			phase: phase({ port }),
			segment: segment(),
			rest: state(['--port', '9001']),
		});

		expect(result).toMatchObject({
			valid: true,
			model: { port: 9001 },
			issues: [{ message: '--port is deprecated' }],
		});
	});

	it('preserves value sources when claiming CLI tokens', () => {
		const values = new Values().mount(
			[],
			[
				{
					name: 'settings',
					value: { port: 9000 },
				},
			],
		);
		const rest: Rest = {
			tokens: symbols(['--port', '9001']),
			values,
			envs: new Envs(),
		};
		const attempt = fromCLI({
			param: param(name('port'), cli(['--port']), schema(z.number())),
			view: rest.tokens,
			rest,
		});

		assertAttempt(attempt);
		expect(attempt.value.rest.values).toBe(values);
		expect(texts(attempt.value.rest.tokens)).toEqual([]);
	});

	describe('phase', () => {
		it('advances the horizon when the phase consumes it', () => {
			const rest = state(['--foo', '--bar', '-c', 'app.json', 'auth0', '--x', '--y=z']);
			const config = param(name('config'), cli(['-c']), schema(z.string()));
			const x = param(name('x'), cli(['--x']), schema(z.string().optional()));
			const binding = bindPhase({
				phase: phase({ config, x }),
				segment: segment(),
				rest,
			});

			expect(binding).toMatchObject({
				valid: true,
				model: {
					config: 'app.json',
					x: undefined,
				},
			});
			expect(texts(binding.rest.tokens)).toEqual(['--foo', '--bar', 'auth0', '--x', '--y=z']);
		});

		it('retries absent parameters after another parameter advances the horizon', () => {
			const rest = state(['--target', 'local', '--port', '9000', 'auth0']);
			const port = param(name('port'), cli(['--port']), schema(z.number()));
			const target = param(name('target'), cli(['--target']), schema(z.string()));
			const binding = bindPhase({
				// Port deliberately comes first. It is initially beyond the horizon.
				phase: phase({ port, target }),
				segment: segment(),
				rest,
			});

			expect(binding).toMatchObject({
				valid: true,
				model: {
					port: 9000,
					target: 'local',
				},
			});
			expect(texts(binding.rest.tokens)).toEqual(['auth0']);
		});
	});
});

function symbols(argv: string[]): Tokenizer<Symbol> {
	const tokens = tokenize(argv).filter((token): token is Symbol => {
		return token.type === 'flag' || token.type === 'setter' || token.type === 'word';
	});

	return new Tokenizer(tokens);
}

function state(argv: string[]): Rest {
	return {
		tokens: symbols(argv),
		values: new Values(),
		envs: new Envs(),
	};
}

function phase(params: Record<string, AnyParam>) {
	return {
		model: {
			params,
			steps: Object.keys(params).map(
				(name) => (current: object, bindings: Record<string, unknown>) => ({
					ok: true as const,
					value: {
						...current,
						[name]: bindings[name],
					},
				}),
			),
		},
		routes: [],
		values: [],
		envs: [],
	};
}

function segment() {
	return {
		range: { start: -1 },
		path: [],
	};
}

function assertAttempt<T>(
	attempt: Maybe<Binding<T>>,
): asserts attempt is { readonly exists: true; readonly value: Binding<T> } {
	expect(attempt).toMatchObject({ exists: true });
}

function texts(tokens: Iterable<Symbol>): string[] {
	return Array.from(tokens, (token) => token.text);
}

type Equal<L, R> =
	(<T>() => T extends L ? 1 : 2) extends <T>() => T extends R ? 1 : 2
		? (<T>() => T extends R ? 1 : 2) extends <T>() => T extends L ? 1 : 2
			? true
			: false
		: false;

function expectType<T extends true>(_value: T): void {
	// Compile-time assertion.
}
