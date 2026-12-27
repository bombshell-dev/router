import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { checkpoint, command, name, option, parse, schema } from '../mod.ts';
import type { Done, Next, Route } from '../lib/types.ts';

describe('checkpoint()', () => {
	it('validates sources and binds their values after resuming', () => {
		const app = command(name('server'), checkpoint(), option(name('port'), schema(z.number())));
		const first = parse(app, { argv: [] });
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
		if (!first.ok) throw new Error('expected increment');

		expect(first.resume([{ name: 'config', value: { port: 4100 } }])).toMatchObject({
			ok: true,
			method: 'execute',
			model: { port: 4100 },
		});
	});

	it('reports malformed sources through the ordinary issue path', () => {
		const app = command(name('server'), checkpoint());
		const first = parse(app, { argv: [] });
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
		if (!first.ok) throw new Error('expected increment');

		// @ts-expect-error JavaScript callers can supply invalid source arrays.
		expect(first.resume(null)).toMatchObject({
			ok: false,
			code: 'unprocessable-content',
			issues: [{ message: 'expected an array of value sources' }],
		});

		// @ts-expect-error JavaScript callers can supply invalid source entries.
		expect(first.resume([null, { name: 123 }])).toMatchObject({
			ok: false,
			code: 'unprocessable-content',
			issues: [
				{ message: 'expected a value source', path: [0] },
				{ message: 'expected a string', path: [1, 'name'] },
				{ message: 'expected a value', path: [1, 'value'] },
			],
		});
	});

	it('accepts an explicit undefined source value', () => {
		const app = command(
			name('server'),
			checkpoint(),
			option(name('port'), schema(z.number().default(4100))),
		);
		const first = parse(app, { argv: [] });
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
		if (!first.ok) throw new Error('expected increment');

		expect(first.resume([{ name: 'config', value: undefined }])).toMatchObject({
			ok: true,
			method: 'execute',
			model: { port: 4100 },
		});
	});

	it('rejects a parameter redeclared after a checkpoint', () => {
		const app = command(
			name('server'),
			// @ts-expect-error the redeclaration is invalid by design.
			option(name('port'), schema(z.number().default(4100))),
			checkpoint(),
			option(name('port'), schema(z.number().default(5000))),
		) as unknown as Route<
			'server',
			'help' | 'execute',
			readonly [Next<{ port: number }, [], unknown>, Done<{}, []>]
		>;
		const first = parse(app, { argv: ['--port', '9000'] });
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
		if (!first.ok) throw new Error('expected increment');

		expect(first).toMatchObject({ model: { port: 9000 } });
		expect(first.resume([])).toMatchObject({
			ok: false,
			code: 'unprocessable-content',
			issues: [{ message: 'already declared in an earlier phase', path: ['port'] }],
		});
	});
});
