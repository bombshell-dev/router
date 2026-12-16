import { describe, it } from 'vitest';
import { type } from 'arktype';
import { name } from '../lib/definition.ts';
import { extend } from '../lib/extend.ts';
import { option } from '../lib/option.ts';
import { schema } from '../lib/param.ts';
import { route } from '../lib/route.ts';
import type { ModelOf } from '../lib/types.ts';

describe('extend() types', () => {
	it('is a polymorphic identity when it has no elements', () => {
		const identity = extend();
		const start = route(name('simulacrum'));

		const same = identity(start);
		const answer = identity(42 as const);

		expectType<Equal<typeof same, typeof start>>(true);
		expectType<Equal<typeof answer, 42>>(true);
	});

	it('packages several route elements as one route element', () => {
		const address = extend(
			option(name('domain'), schema(type('string'))),
			option(name('port'), schema(type('number'))),
		);

		const app = route(name('simulacrum'), option(name('host'), schema(type('string'))), address);

		expectType<Equal<ModelOf<typeof app>, { host: string; domain: string; port: number }>>(true);
	});

	it('composes ordinary functions', () => {
		const stringify = extend(
			(value: number) => value + 1,
			(value: number) => String(value),
		);
		const result = stringify(1);

		expectType<Equal<typeof result, string>>(true);
	});

	it('can apply the same extension to different route states', () => {
		const address = extend(
			option(name('domain'), schema(type('string'))),
			option(name('port'), schema(type('number'))),
		);

		const root = route(
			name('simulacrum'),
			option(name('verbose'), schema(type('boolean'))),
			address,
		);

		const child = route(name('auth0'), address);

		expectType<Equal<ModelOf<typeof root>, { verbose: boolean; domain: string; port: number }>>(
			true,
		);
		expectType<Equal<ModelOf<typeof child>, { domain: string; port: number }>>(true);
	});

	it('rejects adjacent elements whose types do not align', () => {
		const count = (value: { label: string }): number => value.label.length;
		const label = (value: string): string => value.toUpperCase();
		const invalid = extend(count, label);

		check(() => {
			// @ts-expect-error the invalid composition cannot consume its input.
			invalid({ label: 'hello' });
		});
	});

	it('rejects an extension that cannot consume its pipeline seed', () => {
		const stringify = extend((value: number): string => String(value));

		check(() => {
			// @ts-expect-error stringify cannot consume a RouteZero.
			route(name('simulacrum'), stringify);
		});
	});
});

type Equal<L, R> =
	(<T>() => T extends L ? 1 : 2) extends <T>() => T extends R ? 1 : 2
		? (<T>() => T extends R ? 1 : 2) extends <T>() => T extends L ? 1 : 2
			? true
			: false
		: false;

function expectType<T extends true>(_value: T): void {
	// Compile-time assertion.
}

function check(_body: () => void): void {
	// Compile the callback without executing it.
}
