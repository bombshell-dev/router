import { describe, expect, it } from 'vitest';
import { type } from 'arktype';
import * as z from 'zod';
import { dynamic } from '../mod.ts';
import { command } from '../lib/command.ts';
import { checkpoint } from '../lib/checkpoint.ts';
import { name } from '../lib/definition.ts';
import type { ConjoinPhases, PhasesOf, Seed } from '../lib/dynamic.ts';
import { extend } from '../lib/extend.ts';
import { option } from '../lib/option.ts';
import { schema } from '../lib/param.ts';
import { parse } from '../lib/parse.ts';
import { printHelp } from '../lib/print.ts';
import { cli } from '../lib/read.ts';
import { route, version } from '../lib/route.ts';
import type {
	AnyRoute,
	ChildrenOf,
	ContinuationOf,
	Done,
	Execute,
	Help,
	MethodsOf,
	ModelOf,
	Next,
	Parse,
	ParseIncrement,
	RequirementOf,
	RequirementsOf,
	Route,
	RoutePath,
	Schema,
	Version,
} from '../lib/types.ts';
import { toggle } from '../lib/toggle.ts';
import { withValues } from '../lib/values.ts';

const config: Schema<Config> = type({ services: 'string[]' });

const plugins: Schema<Plugins> = type({ names: 'string[]' });

const frontmatter: Schema<Frontmatter> = type({ properties: 'string[]' });

describe('dynamic()', () => {
	it('starts its extension with a fresh phase', () => {
		type Child = Route<'serve', 'help' | 'execute', readonly [Done<{ port: number }, []>]>;
		type Before = Route<
			'simulacrum',
			'help' | 'execute',
			readonly [Done<{ config: string }, readonly [Child]>]
		>;
		type Next = Seed<Before>;

		expectType<Equal<ModelOf<Next>, {}>>(true);
		expectType<Equal<ChildrenOf<Next>, readonly []>>(true);
		expectType<Equal<PhasesOf<Next>, readonly [Done<{}, []>]>>(true);
	});

	it('replaces the terminal continuation before appending downstream phases', () => {
		type A = Route<
			'simulacrum',
			'help' | 'execute',
			readonly [Next<{ a: string }, [], Config>, Done<{ b: number }, []>]
		>;
		type B = Route<
			'simulacrum',
			'help' | 'execute',
			readonly [Next<{ c: boolean }, [], Plugins>, Done<{ d: string }, []>]
		>;
		type Actual = ConjoinPhases<A, B, Services>;
		type Expected = readonly [
			Next<{ a: string }, [], Config>,
			Next<{ b: number }, [], Services>,
			Next<{ c: boolean }, [], Plugins>,
			Done<{ d: string }, []>,
		];

		expectType<Equal<Actual, Expected>>(true);
	});

	it('infers its requirements and resolver input from the schema', () => {
		const app = command(
			name('simulacrum'),
			option(name('config'), schema(type('string'))),
			dynamic(config, (value) => {
				expectType<Equal<typeof value, Config>>(true);
				return extend();
			}),
		);

		expectType<Equal<RequirementsOf<typeof app>, readonly [Config]>>(true);
		expectType<Equal<RequirementOf<typeof app>, Config>>(true);
	});

	it('collects recursive requirements in resume order', () => {
		const app = command(
			name('simulacrum'),
			dynamic(config, (_config: Config) =>
				extend(dynamic(plugins, (_plugins: Plugins) => extend())),
			),
		);

		type Next = ContinuationOf<typeof app>;

		expectType<Equal<RequirementsOf<typeof app>, readonly [Config, Plugins]>>(true);
		expectType<Equal<RequirementOf<typeof app>, Config>>(true);
		expectType<Equal<RequirementsOf<Next>, readonly [Plugins]>>(true);
		expectType<Equal<RequirementOf<Next>, Plugins>>(true);
	});

	it('accepts schema input and passes transformed output to its extension', () => {
		const app = command(
			name('server'),
			dynamic(z.string().transform(Number), (port) => {
				expectType<Equal<typeof port, number>>(true);
				return extend(
					withValues([{ name: 'settings', value: { port } }]),
					option(name('port'), schema(z.number())),
				);
			}),
		);

		expectType<Equal<RequirementOf<typeof app>, string>>(true);
		expectType<Equal<ModelOf<typeof app>, { port: number }>>(true);

		const first = parse(app, { argv: [] });
		assertIncrement(first, {});

		check(() => {
			// @ts-expect-error resume accepts the schema input, not its output.
			first.resume(4100);
			// @ts-expect-error resume accepts a value directly.
			first.resume({ ok: true, value: '4100' });
		});

		const result = first.resume('4100');
		expect(result).toMatchObject({
			ok: true,
			method: 'execute',
			route: '/',
			model: { port: 4100 },
		});
	});

	it('requires a schema and a resolver accepting its output', () => {
		check(() => {
			// @ts-expect-error every dynamic requirement must have a schema.
			dynamic((_value: string) => extend());
			// @ts-expect-error the resolver receives the schema's output type.
			dynamic(z.string().transform(Number), (_value: string) => extend());
		});
	});

	it('infers its continuation from the returned extension', () => {
		const app = command(
			name('simulacrum'),
			option(name('config'), schema(type('string'))),
			dynamic(config, (_config: Config) =>
				extend(
					option(name('port'), schema(type('number'))),
					option(name('domain'), schema(type('string'))),
				),
			),
		);

		type Next = ContinuationOf<typeof app>;

		expectType<Equal<ModelOf<Next>, { config: string; port: number; domain: string }>>(true);
		expectType<
			Equal<
				PhasesOf<Next>,
				readonly [Done<{ config: string }, []>, Done<{ port: number; domain: string }, []>]
			>
		>(true);
	});

	it('preserves a concrete command supplied through dynamic input', () => {
		const plugin = command(name('serve'), option(name('port'), schema(type('number'))));
		type Plugin = typeof plugin;
		const app = command(
			name('simulacrum'),
			dynamic(
				z.custom<Plugin>((value) => value === plugin),
				(plugin: Plugin) => extend(plugin),
			),
		);
		type Next = ContinuationOf<typeof app>;

		expectType<Equal<RequirementOf<typeof app>, Plugin>>(true);
		expectType<Equal<ChildrenOf<Next>[0]['name'], 'serve'>>(true);
		expectType<Equal<ModelOf<ChildrenOf<Next>[0]>, { port: number }>>(true);

		const first = parse(app, {
			argv: ['serve', '--port', '4100'],
		});
		assertIncrement(first, {});

		const result = first.resume(plugin);
		expect(result).toMatchObject({
			ok: true,
			method: 'execute',
			route: '/serve',
			model: { port: 4100 },
		});
	});

	it('preserves the resume boundary for runtime-sized command extensions', () => {
		const serve = command(name('serve'));
		const commands: Schema<PluginSet> = z.object({
			commands: z.array(z.custom<AnyRoute>((value) => value === serve)),
		});
		const app = command(
			name('simulacrum'),
			dynamic(commands, (plugins: PluginSet) => extend(...plugins.commands)),
		);

		expectType<Equal<RequirementOf<typeof app>, PluginSet>>(true);
		expectType<Equal<ParseIncrement<typeof app>['model'], {}>>(true);

		const first = parse(app, { argv: ['serve'] });
		assertIncrement(first, {});

		const result = first.resume({ commands: [serve] });
		expect(result).toMatchObject({
			ok: true,
			method: 'execute',
			route: '/serve',
		});
	});

	it('preserves the resume boundary for runtime-sized extensions', () => {
		const serve = command(name('serve'), option(name('port'), schema(type('number'))));
		const app = command(
			name('xmd'),
			option(name('path'), schema(type('string'))),
			dynamic(z.array(z.string()).readonly(), (declared: readonly string[]) =>
				extend(...declared.map((property) => option(name(property), schema(type('string'))))),
			),
			option(name('raw'), schema(type('string | undefined'))),
			serve,
		);

		expectType<Equal<RequirementOf<typeof app>, readonly string[]>>(true);
		expectType<
			Equal<
				ParseIncrement<typeof app>['model'],
				{
					path: string;
				}
			>
		>(true);

		type Continued = ModelOf<ContinuationOf<typeof app>>;
		expectType<Equal<Continued['path'], string>>(true);
		expectType<Equal<Continued['raw'], string | undefined>>(true);
		expectType<Equal<ModelOf<typeof app, '/serve'>, { port: number }>>(true);

		const first = parse(app, {
			argv: ['--path', 'doc.md', '--author', 'Ada', '--raw', 'true'],
		});
		assertIncrement(first, { path: 'doc.md' });

		const result = first.resume(['author']);
		expect(result).toMatchObject({
			ok: true,
			model: { path: 'doc.md', author: 'Ada', raw: 'true' },
		});
		if (!result.ok || result.method !== 'execute' || result.route !== '/') {
			// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
			throw new Error('expected root execute result');
		}
		expectType<
			Equal<
				typeof result.model,
				{
					path: string;
					raw: string | undefined;
				}
			>
		>(true);
	});

	it('preserves the boundary for generated options with explicit CLI readers', () => {
		const generated = (property: string) =>
			option(name(property), cli([`--${property}`]), schema(type('string | undefined')));
		const app = command(
			name('xmd'),
			option(name('file'), cli(['--file']), schema(type('string'))),
			dynamic(frontmatter, (frontmatter: Frontmatter) =>
				extend(...frontmatter.properties.map(generated)),
			),
			option(name('raw'), cli(['--raw'], { switch: true }), schema(type('boolean | undefined'))),
		);

		expectType<Equal<RequirementOf<typeof app>, Frontmatter>>(true);

		const step = parse(app, {
			argv: ['--file', 'doc.md', '--props-name', 'Ada'],
		});
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
		if (!step.ok || !('resume' in step)) throw new Error('expected increment');
		expectType<Equal<typeof step.model, { file: string }>>(true);

		const result = step.resume({ properties: ['props-name'] });
		if (!result.ok || result.method !== 'execute') {
			// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
			throw new Error('expected execute result');
		}
		expect(result).toMatchObject({
			model: { file: 'doc.md', 'props-name': 'Ada' },
		});
		expectType<
			Equal<
				typeof result.model,
				{
					file: string;
					raw: boolean | undefined;
				}
			>
		>(true);
	});

	it('preserves the resume boundary for unknown requirements', () => {
		const app = command(
			name('xmd'),
			option(name('path'), schema(type('string'))),
			dynamic(type('unknown'), (input: unknown) => {
				const declared = Array.isArray(input)
					? input.filter((value): value is string => typeof value === 'string')
					: [];
				return extend(
					...declared.map((property) => option(name(property), schema(type('string')))),
				);
			}),
		);

		expectType<Equal<RequirementOf<typeof app>, unknown>>(true);
		expectType<
			Equal<
				ParseIncrement<typeof app>['model'],
				{
					path: string;
				}
			>
		>(true);

		const first = parse(app, {
			argv: ['--path', 'doc.md', '--author', 'Ada'],
		});
		assertIncrement(first, { path: 'doc.md' });

		const result = first.resume(['author']);
		expect(result).toMatchObject({
			ok: true,
			model: { path: 'doc.md', author: 'Ada' },
		});
	});

	it('preserves route-level controls across phases', () => {
		const app = command(
			name('simulacrum'),
			version('1.2.0'),
			option(name('config'), schema(type('string'))),
			dynamic(config, (_config: Config) => extend(option(name('port'), schema(type('number'))))),
		);

		type Next = ContinuationOf<typeof app>;

		expectType<Equal<MethodsOf<Next>, 'help' | 'execute' | 'version'>>(true);
		expectType<Equal<ModelOf<Next>, { config: string; port: number }>>(true);
	});

	it('continues composing from the conjoined route', () => {
		const app = command(
			name('simulacrum'),
			dynamic(config, (_config: Config) => extend()),
			option(name('port'), schema(type('number'))),
		);

		expectType<Equal<ModelOf<typeof app>, { port: number }>>(true);
		expectType<
			Equal<PhasesOf<typeof app>, readonly [Next<{}, [], Config>, Done<{ port: number }, []>]>
		>(true);
	});

	it('rejects a parameter redeclared by a dynamic extension', () => {
		check(() => {
			command(
				name('simulacrum'),
				// @ts-expect-error an earlier phase already declares port.
				option(name('port'), schema(type('number'))),
				dynamic(type('unknown'), () => option(name('port'), schema(type('number')))),
			);
		});
	});

	it('rejects a parameter redeclared after a dynamic phase', () => {
		check(() => {
			command(
				name('simulacrum'),
				// @ts-expect-error an earlier phase already declares port.
				option(name('port'), schema(type('number'))),
				dynamic(type('unknown'), () => extend()),
				option(name('port'), schema(type('number'))),
			);
		});
	});

	it('derives path models and final intents from the phase tuple', () => {
		const app = route(
			name('simulacrum'),
			version('1.2.0'),
			option(name('config'), schema(type('string'))),
			checkpoint(),
			dynamic(type('unknown'), () => extend(command(name('dyn')))),
			option(name('delay'), schema(type('number'))),
			command(name('serve'), option(name('port'), schema(type('number')))),
		);

		type Final = Extract<Parse<ContinuationOf<ContinuationOf<typeof app>>>, { readonly ok: true }>;
		type Root = { config: string; delay: number };

		expectType<Equal<ModelOf<typeof app, '/'>, Root>>(true);
		expectType<Equal<ModelOf<typeof app, '/dyn'>, {}>>(true);
		expectType<Equal<ModelOf<typeof app, '/serve'>, { port: number }>>(true);
		expectType<
			Equal<
				Final,
				| Help<'/'>
				| Version<'/'>
				| Help<'/dyn'>
				| Execute<'/dyn', { '/': Root; '/dyn': {} }>
				| Help<'/serve'>
				| Execute<'/serve', { '/': Root; '/serve': { port: number } }>
			>
		>(true);
	});

	it('rejects a resolver that does not return an extension', () => {
		check(() => {
			// @ts-expect-error a command is a definition, not a route extension.
			dynamic(config, (_config: Config) => command(name('serve')));
		});
	});

	describe('parse()', () => {
		describe('single checkpoint', () => {
			it('returns an increment containing only its phase model', () => {
				const app = command(
					name('simulacrum'),
					option(name('config'), schema(type('string'))),
					dynamic(config, (_config: Config) => extend()),
				);
				const result = parse(app, {
					argv: ['--config', 'simulacrum.json'],
				});

				type Success = Extract<typeof result, { readonly ok: true }>;

				expectType<Equal<Success, ParseIncrement<typeof app>>>(true);
				assertIncrement(result, { config: 'simulacrum.json' });
			});

			it('validates its phase before exposing an increment', () => {
				const app = command(
					name('simulacrum'),
					option(name('config'), schema(type('string'))),
					dynamic(config, (_config: Config) => extend()),
				);
				const result = parse(app, { argv: [] });

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					issues: [{ path: ['config'] }],
				});
			});

			it('applies the returned extension and completes the parse', () => {
				const app = command(
					name('simulacrum'),
					option(name('config'), schema(type('string'))),
					dynamic(config, (_config: Config) =>
						extend(option(name('port'), schema(type('number')))),
					),
				);
				const first = parse(app, {
					argv: ['--config', 'simulacrum.json', '--port', '9001'],
				});

				assertIncrement(first, { config: 'simulacrum.json' });
				const result = first.resume({ services: [] });

				expect(result).toMatchObject({
					ok: true,
					method: 'execute',
					route: '/',
					model: {
						config: 'simulacrum.json',
						port: 9001,
					},
				});
			});

			it('turns an invalid requirement into unprocessable content', () => {
				const app = command(
					name('simulacrum'),
					option(name('config'), schema(type('string'))),
					dynamic(config, (_config: Config) => extend()),
				);
				const first = parse(app, {
					argv: ['--config', 'broken.json'],
				});

				assertIncrement(first, { config: 'broken.json' });
				// @ts-expect-error JavaScript callers can supply invalid requirements.
				const result = first.resume({ services: 'invalid' });

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/',
					path: [],
				});
				if (result.ok || result.code !== 'unprocessable-content') {
					// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
					throw new Error('expected validation issues');
				}
				expect(result.issues).toHaveLength(1);
				expect([...(result.issues[0].path ?? [])]).toEqual(['services']);

				expect(first.resume({ services: [] })).toMatchObject({
					ok: true,
					method: 'execute',
					model: { config: 'broken.json' },
				});
			});

			it('preserves schema issue paths on a child route', () => {
				const child = command(
					name('plugins'),
					dynamic(
						z.unknown().pipe(
							z.object({
								plugins: z.array(z.object({ name: z.string() })),
							}),
						),
						(value) => extend(command(name(value.plugins[0].name.toUpperCase()))),
					),
				);
				const app = command(name('server'), child);
				const first = parse(app, { argv: ['plugins', '--help'] });
				assertIncrementAt(first, '/plugins');

				const result = first.resume({ plugins: [{ name: 123 }] });
				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/plugins',
					path: ['plugins'],
					issues: [{ path: ['plugins', 0, 'name'] }],
				});
			});

			it('preserves schema validation messages', () => {
				const app = command(
					name('server'),
					dynamic(z.string().min(1, 'plugin name is required'), (value) =>
						extend(command(name(value))),
					),
				);
				const first = parse(app, { argv: [] });
				assertIncrement(first, {});

				expect(first.resume('')).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					issues: [{ message: 'plugin name is required', path: [] }],
				});
			});

			it('validates result-shaped objects as ordinary input', () => {
				const app = command(
					name('server'),
					dynamic(z.object({ ok: z.literal(false), value: z.string() }), (input) =>
						extend(
							withValues([
								{
									name: 'settings',
									value: { label: input.value },
								},
							]),
							option(name('label'), schema(z.string())),
						),
					),
				);
				const first = parse(app, { argv: [] });
				assertIncrement(first, {});

				expect(first.resume({ ok: false, value: 'ready' })).toMatchObject({
					ok: true,
					method: 'execute',
					model: { label: 'ready' },
				});
			});

			it('reports asynchronous schemas as unprocessable content', () => {
				const asynchronous: Schema<string> = {
					'~standard': {
						version: 1,
						vendor: 'test',
						validate: (value) => Promise.resolve({ value: String(value) }),
					},
				};
				const app = command(
					name('server'),
					dynamic(asynchronous, (value) => extend(command(name(value)))),
				);
				const first = parse(app, { argv: [] });
				assertIncrement(first, {});

				expect(first.resume('serve')).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					issues: [{ message: 'async schemas are not allowed' }],
				});
			});
		});

		describe('recursive phases', () => {
			it('binds every phase from the original CLI source', () => {
				const app = command(
					name('simulacrum'),
					option(name('a'), schema(type('string'))),
					dynamic(config, (_config: Config) =>
						extend(
							option(name('b'), schema(type('string'))),
							dynamic(plugins, (_plugins: Plugins) =>
								extend(option(name('c'), schema(type('string')))),
							),
						),
					),
				);
				const first = parse(app, {
					argv: ['--a', 'one', '--b', 'two', '--c', 'three'],
				});

				assertIncrement(first, { a: 'one' });
				const second = first.resume({ services: [] });

				assertIncrement(second, { b: 'two' });
				const result = second.resume({ names: [] });

				expect(result).toMatchObject({
					ok: true,
					method: 'execute',
					route: '/',
					model: { a: 'one', b: 'two', c: 'three' },
				});
			});

			it('does not let a later phase rebind a completed parameter', () => {
				const app = command(
					name('simulacrum'),
					option(name('a'), schema(type('string'))),
					dynamic(config, (_config: Config) => extend(option(name('b'), schema(type('string'))))),
				);
				const first = parse(app, {
					argv: ['--a', 'one', '--b', 'two', '--a', 'three'],
				});

				assertIncrement(first, { a: 'one' });
				const result = first.resume({ services: [] });

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					issues: [{ message: 'unexpected "--a"' }, { message: 'unexpected "three"' }],
				});
			});

			it('rejects a parameter redeclared by a dynamic extension', () => {
				const app = command(
					name('simulacrum'),
					// @ts-expect-error the redeclaration is invalid by design.
					option(name('port'), schema(z.number().default(3000))),
					dynamic(z.array(z.string()), () =>
						option(name('port'), schema(z.number().default(8080))),
					),
				) as unknown as Route<
					'simulacrum',
					'help' | 'execute',
					readonly [Next<{ port: number }, [], unknown>, Done<{}, []>]
				>;
				const first = parse(app, { argv: ['--port', '9000'] });

				assertIncrement(first, { port: 9000 });
				const result = first.resume([]);

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/',
					path: [],
					issues: [{ message: 'already declared in an earlier phase', path: ['port'] }],
				});
			});

			it('rejects a parameter redeclared after a dynamic phase', () => {
				const app = command(
					name('simulacrum'),
					// @ts-expect-error the redeclaration is invalid by design.
					option(name('port'), schema(z.number().default(3000))),
					dynamic(z.array(z.string()), () => extend()),
					option(name('port'), schema(z.number().default(8080))),
				) as unknown as Route<
					'simulacrum',
					'help' | 'execute',
					readonly [Next<{ port: number }, [], unknown>, Done<{}, []>]
				>;
				const first = parse(app, { argv: ['--port', '9000'] });

				assertIncrement(first, { port: 9000 });
				const result = first.resume([]);

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/',
					path: [],
					issues: [{ message: 'already declared in an earlier phase', path: ['port'] }],
				});
			});
		});

		describe('dynamic routes', () => {
			it('assigns precursor tokens to the parent of a dynamic child', () => {
				const auth0 = command(name('auth0'));
				const clean = command(
					name('clean'),
					toggle(name('truncate')),
					dynamic(type('unknown'), () => extend(auth0)),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, {
					argv: ['clean', '--truncate', 'auth0'],
				});

				expect(increment).toMatchObject({
					route: '/clean',
					model: { truncate: true },
				});

				type Actual = Extract<typeof increment, { readonly ok: true; readonly route: '/clean' }>;
				type Expected = ParseIncrement<typeof clean, '/clean', { '/': {} }>;

				expectType<Equal<Actual, Expected>>(true);
				assertIncrementAt(increment, '/clean');

				const result = increment.resume({ names: ['auth0'] });
				expect(result).toMatchObject({
					method: 'execute',
					route: '/clean/auth0',
					models: {
						'/': {},
						'/clean': { truncate: true },
						'/clean/auth0': {},
					},
				});
			});

			it('assigns tokens after a dynamic selector to the child', () => {
				const auth0 = command(name('auth0'), toggle(name('verbose')));
				const clean = command(
					name('clean'),
					toggle(name('verbose')),
					dynamic(plugins, (_plugins: Plugins) => extend(auth0)),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, {
					argv: ['clean', 'auth0', '--verbose'],
				});

				expect(increment).toMatchObject({
					route: '/clean',
					model: { verbose: false },
				});
				assertIncrementAt(increment, '/clean');

				const result = increment.resume({ names: ['auth0'] });

				expect(result).toMatchObject({
					method: 'execute',
					route: '/clean/auth0',
					models: {
						'/': {},
						'/clean': { verbose: false },
						'/clean/auth0': { verbose: true },
					},
				});
			});

			it('adds parameters and children to the same later phase', () => {
				const auth0 = command(name('auth0'));
				const clean = command(
					name('clean'),
					dynamic(plugins, (_plugins: Plugins) => extend(toggle(name('audit')), auth0)),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, {
					argv: ['clean', '--audit', 'auth0'],
				});

				expect(increment).toMatchObject({
					route: '/clean',
					model: {},
				});
				assertIncrementAt(increment, '/clean');

				const result = increment.resume({ names: ['auth0'] });

				expect(result).toMatchObject({
					method: 'execute',
					route: '/clean/auth0',
					models: {
						'/': {},
						'/clean': { audit: true },
						'/clean/auth0': {},
					},
				});
			});

			it('gives a dynamic child selector priority over an option value', () => {
				const auth0 = command(name('auth0'));
				const clean = command(
					name('clean'),
					dynamic(plugins, (_plugins: Plugins) =>
						extend(option(name('target'), schema(type('string'))), auth0),
					),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, {
					argv: ['clean', '--target', 'auth0'],
				});

				assertIncrementAt(increment, '/clean');
				const result = increment.resume({ names: ['auth0'] });

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/clean/auth0',
					issues: [{ message: '--target requires a value' }],
				});
			});

			it('does not let a parent claim tokens after its child selector', () => {
				const auth0 = command(name('auth0'), toggle(name('audit')));
				const clean = command(
					name('clean'),
					dynamic(plugins, (_plugins: Plugins) => extend(toggle(name('audit')), auth0)),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, {
					argv: ['clean', 'auth0', '--audit'],
				});

				expect(increment).toMatchObject({
					route: '/clean',
					model: {},
				});
				assertIncrementAt(increment, '/clean');

				const result = increment.resume({ names: ['auth0'] });

				expect(result).toMatchObject({
					method: 'execute',
					route: '/clean/auth0',
					models: {
						'/': {},
						'/clean': { audit: false },
						'/clean/auth0': { audit: true },
					},
				});
			});

			it('defers an unknown token until the route frame is final', () => {
				const clean = command(
					name('clean'),
					dynamic(plugins, (_plugins: Plugins) => extend()),
				);
				const app = command(name('simulacrum'), clean);
				const increment = parse(app, { argv: ['clean', 'auth0'] });

				expect(increment).toMatchObject({
					route: '/clean',
					model: {},
				});
				assertIncrementAt(increment, '/clean');

				const result = increment.resume({ names: [] });

				expect(result).toMatchObject({
					ok: false,
					code: 'unprocessable-content',
					route: '/clean',
					issues: [{ message: 'unexpected "auth0"' }],
				});
			});
		});

		describe('nested route frames', () => {
			it('yields phase-local models and finishes with path-addressed models', () => {
				const clean = command(
					name('clean'),
					toggle(name('truncate')),
					dynamic(type({ child: 'true' }), (_child: { readonly child: true }) => extend()),
				);
				const app = command(
					name('simulacrum'),
					option(name('config'), schema(type('string'))),
					clean,
					dynamic(type({ root: 'true' }), (_root: { readonly root: true }) => extend()),
				);
				const root = parse(app, {
					argv: ['--config', 'app.json', 'clean', '--truncate'],
				});

				type Root = Extract<typeof root, { readonly ok: true }>;
				expectType<Equal<Root, ParseIncrement<typeof app>>>(true);
				assertIncrement(root, { config: 'app.json' });
				const child = root.resume({ root: true });

				expect(child).toMatchObject({
					route: '/clean',
					model: { truncate: true },
				});

				type Actual = Extract<typeof child, { readonly ok: true; readonly route: '/clean' }>;
				type Expected = ParseIncrement<typeof clean, '/clean', { '/': { config: string } }>;

				expectType<Equal<Actual, Expected>>(true);
				assertIncrementAt(child, '/clean');

				const result = child.resume({ child: true });

				expect(result).toMatchObject({
					ok: true,
					method: 'execute',
					route: '/clean',
					models: {
						'/': { config: 'app.json' },
						'/clean': { truncate: true },
					},
				});
			});
		});

		describe('controls', () => {
			it('waits for a phase that can introduce the requested help route', () => {
				const auth0 = command(name('auth0'));
				const app = command(
					name('simulacrum'),
					dynamic(plugins, (_plugins: Plugins) => extend(auth0)),
				);
				const first = parse(app, { argv: ['auth0', '--help'] });

				assertIncrement(first, {});
				const result = first.resume({ names: ['auth0'] });

				expect(result).toMatchObject({
					ok: true,
					method: 'help',
					route: '/auth0',
				});
			});

			it('waits for all root phases before returning root help', () => {
				const app = command(
					name('simulacrum'),
					dynamic(plugins, (_plugins: Plugins) => extend()),
				);
				const first = parse(app, { argv: ['--help'] });

				assertIncrement(first, {});
				const result = first.resume({ names: [] });

				expect(result).toMatchObject({
					ok: true,
					method: 'help',
					route: '/',
				});
			});

			it('prints declarations from both sides of a dynamic phase', () => {
				const app = route(
					name('simulacrum'),
					option(name('config')),
					dynamic(plugins, (_plugins: Plugins) => option(name('dyno'))),
					option(name('delay')),
					command(name('serve')),
				);
				const first = parse(app, { argv: ['--help'] });

				assertIncrement(first, { config: undefined });
				const result = first.resume({ names: [] });

				expect(result).toMatchObject({
					ok: true,
					method: 'help',
					route: '/',
				});
				if (!result.ok || result.method !== 'help') {
					// oxlint-disable-next-line bombshell-dev/no-generic-error -- This assertion reports an unexpected test result.
					throw new Error('expected help');
				}

				expect(printHelp(result)).toBe(`simulacrum

Usage:
  simulacrum [OPTIONS] <COMMAND>

Commands:
  serve

Options:
  --config <VALUE>
  --dyno <VALUE>
  --delay <VALUE>
  -h, --help        Print help`);
			});

			it('resolves version against a route introduced by a phase', () => {
				const release = route(name('release'), version('2.0.0'));
				const app = command(
					name('simulacrum'),
					dynamic(plugins, (_plugins: Plugins) => extend(release)),
				);
				const first = parse(app, { argv: ['release', '--version'] });

				assertIncrement(first, {});
				const result = first.resume({ names: ['release'] });

				expect(result).toMatchObject({
					ok: true,
					method: 'version',
					route: '/release',
				});
			});

			it('resolves execute against a route introduced by a phase', () => {
				const serve = command(name('serve'));
				const app = command(
					name('simulacrum'),
					dynamic(plugins, (_plugins: Plugins) => extend(serve)),
				);
				const first = parse(app, { argv: ['serve'] });

				assertIncrement(first, {});
				const result = first.resume({ names: ['serve'] });

				expect(result).toMatchObject({
					ok: true,
					method: 'execute',
					route: '/serve',
				});
			});
		});
	});
});

interface Config {
	readonly services: readonly string[];
}

interface Plugins {
	readonly names: readonly string[];
}

interface PluginSet {
	readonly commands: readonly AnyRoute[];
}

interface Frontmatter {
	readonly properties: readonly string[];
}

interface Services {
	readonly count: number;
}

type Equal<L, R> =
	(<T>() => T extends L ? 1 : 2) extends <T>() => T extends R ? 1 : 2
		? (<T>() => T extends R ? 1 : 2) extends <T>() => T extends L ? 1 : 2
			? true
			: false
		: false;

function assertIncrement<R extends AnyRoute>(
	result: Parse<R>,
	model: object,
): asserts result is Parse<R> & ParseIncrement<R> {
	expect(result).toMatchObject({ ok: true, route: '/', model });
	expect('resume' in result).toBe(true);
}

function assertIncrementAt<T, const P extends RoutePath>(
	result: T,
	route: P,
): asserts result is Extract<
	T,
	{ readonly ok: true; readonly route: P; readonly resume: unknown }
> {
	expect(result).toMatchObject({ ok: true, route });
	expect(typeof (result as { readonly resume?: unknown }).resume).toBe('function');
}

function expectType<T extends true>(_value: T): void {
	// Compile-time assertion.
}

function check(_body: () => void): void {
	// Compile the callback without executing it.
}
