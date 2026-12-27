import { bindPhase } from './bind.ts';
import { Envs } from './env.ts';
import type { Symbol } from './read.ts';
import type { Rest } from './rest.ts';
import type { Result } from './result.ts';
import { type AnyToken, type Literal, tokenize } from './tokenize.ts';
import { Tokenizer } from './tokenizer.ts';
import { Values } from './values.ts';
import type {
	AnyIntent,
	AnyPhase,
	AnyPhases,
	AnyRoute,
	Input,
	Issue,
	Method,
	ModelsByRoute,
	Outcome,
	Parse,
	Path,
	RoutePath,
	UnprocessableContent,
} from './types.ts';

export function parse<const R extends AnyRoute>(route: R, input: Input): Parse<R>;

export function parse(route: AnyRoute, input: Input): unknown {
	const tokenizer = new Tokenizer(tokenize(input.argv));
	const help = tokenizer.claimAll(flags('-h', '--help'));
	const version = help.rest.claimAll(flags('-v', '--version'));
	const escape = version.rest.claimAll((t) => t.type === 'separator');
	const literals = escape.rest.claimAll((t) => t.type === 'literal');

	let method: Method = 'execute';

	if (help.tokens.length > 0) {
		method = 'help';
	} else if (version.tokens.length > 0) {
		method = 'version';
	}

	const rest: Rest = {
		tokens: literals.rest as Tokenizer<Symbol>,
		values: new Values().mount([], input.values ?? []),
		envs: new Envs().mount([], input.envs ?? []),
	};

	return advance({
		segments: [
			{
				id: '/',
				route,
				phases: route.phases,
				tokens: Array.from(rest.tokens),
				path: [],
				start: -1,
				model: {},
				issues: [],
				history: [],
			},
		],
		active: 0,
		rest,
		models: {},
		method,
		literals: literals.tokens,
	});
}

function advance(state: ParserState): Outcome<AnyIntent | AnyIncrement> {
	while (true) {
		// Starting from the deepest open segment, synchronously descend through
		// routes visible on each segment's head phase.
		state = search(state);

		const index = state.active;
		let segment = state.segments[index];
		const [phase] = segment.phases;

		state = {
			...state,
			rest: {
				...state.rest,
				values: state.rest.values.mount(segment.path, phase.values),
				envs: state.rest.envs.mount(segment.path, phase.envs),
			},
		};

		const earlier = declared(segment);
		const duplicateParams = conflicts(Object.keys(phase.model.params), earlier);
		if (duplicateParams.length > 0) {
			return unprocessableContent(segment, duplicateParams);
		}

		// Controls are free of ordinary configuration validation. A dynamic phase
		// is the exception: its model is needed by the caller before the remaining
		// route graph (and therefore the final control target) can be known.
		if (state.method !== 'execute' && !phase.resolver) {
			const models = {
				...state.models,
				[segment.id]: segment.model,
			};

			if (index + 1 < state.segments.length) {
				state = {
					...state,
					active: index + 1,
					models,
				};

				continue;
			}

			return resolve({ ...state, models }, segment);
		}

		// Bind only this phase, within this segment's token view.
		//
		// For an open dynamic segment, binding may consume the horizon but may not
		// look beyond it. For a committed segment, `end` is the hard boundary.
		const binding = bindPhase({
			phase,
			segment: {
				range: {
					start: segment.start,
					end: segment.end,
				},
				path: segment.path,
			},
			rest: state.rest,
		});

		const duplicateModel = conflicts(Object.keys(binding.model), earlier);
		if (duplicateModel.length > 0) {
			return unprocessableContent(segment, [...duplicateModel, ...binding.issues]);
		}

		segment = {
			...segment,
			model: {
				...segment.model,
				...binding.model,
			},
			issues: [...segment.issues, ...binding.issues],
		};

		state = {
			...state,
			rest: binding.rest,
			segments: replace(state.segments, index, segment),
		};

		if (!binding.valid) {
			const issues = phase.resolver
				? binding.issues
				: [...unexpected(state, segment), ...binding.issues];

			return unprocessableContent(state.segments[state.segments.length - 1], issues);
		}

		if (phase.resolver) {
			// Binding the phase succeeded, but the requirement is still needed.
			const suspended = state;

			return {
				ok: true,
				route: segment.id,
				model: binding.model,

				resume(value) {
					// AnyPhase erases these exact types with `never`; dynamic() already
					// proved them at its public boundary.
					const resolver = phase.resolver as unknown as (
						requirement: unknown,
					) => Result<(route: AnyRoute) => AnyRoute>;

					const result = resolver(value);
					if (!result.ok) {
						return unprocessableContent(segment, result.issues);
					}

					// The extension operates against the same aggregate route metadata,
					// but begins with one fresh, empty phase.
					const continuation = result.value(seed(segment.route));
					const phases = stitch(continuation.phases, segment.phases.slice(1));
					const history = [...segment.history, phase];

					const next: Segment = {
						...segment,
						route: {
							...continuation,
							phases: [...history, ...phases] as unknown as AnyPhases,
						},
						phases,
						history,
						issues: [...segment.issues, ...(result.issues ?? [])],
					};

					return advance({
						...suspended,
						segments: replace(suspended.segments, index, next),
					});
				},
			};
		}

		// A phase without a resolver is the final phase of this segment.
		const issues = unexpected(state, segment);

		if (issues.length > 0) {
			return unprocessableContent(state.segments[state.segments.length - 1], issues);
		}

		const id = `/${segment.path.join('/')}`;
		const models = {
			...state.models,
			[id]: segment.model,
		};

		// There is already a synchronously matched child segment.
		if (index + 1 < state.segments.length) {
			state = {
				...state,
				active: index + 1,
				models,
			};

			continue;
		}

		// The deepest selected segment is fully resolved.
		return resolve(
			{
				...state,
				models,
			},
			segment,
		);
	}
}

interface ParserState {
	segments: [Segment, ...Segment[]];
	active: number;
	rest: Rest;
	models: ModelsByRoute;
	method: Method;
	literals: Literal[];
}

interface AnyIncrement {
	readonly ok: true;
	readonly route: RoutePath;
	readonly model: object;
	resume(value: unknown): Outcome<AnyIntent | AnyIncrement>;
}

interface Segment {
	id: RoutePath;
	route: AnyRoute;
	path: Path;
	phases: AnyPhases;
	tokens: Symbol[];
	start: number;
	end?: number;
	model: Record<string, unknown>;
	issues: Issue[];
	history: AnyPhase[];
}

function search(state: ParserState): ParserState {
	const segments = [...state.segments] as [Segment, ...Segment[]];
	let rest = state.rest;

	while (true) {
		const index = segments.length - 1;
		const segment = segments[index];
		const [phase] = segment.phases;
		const remaining = new Set(Array.from(rest.tokens, (token) => token.index));
		const selector = segment.tokens.find((token) => {
			return (
				remaining.has(token.index) &&
				token.type === 'word' &&
				phase.routes.some((route) => route.name === token.text)
			);
		});

		if (!selector) {
			return { ...state, segments, rest };
		}

		const child = phase.routes.find((route) => route.name === selector.text)!;
		const path = [...segment.path, child.name];
		const before = segment.tokens.filter((token) => token.index < selector.index);
		const after = segment.tokens.filter((token) => token.index > selector.index);

		segments[index] = {
			...segment,
			tokens: before,
			end: selector.index,
		};
		segments.push({
			id: `/${path.join('/')}`,
			route: child,
			path,
			phases: child.phases,
			tokens: after,
			start: selector.index,
			model: {},
			issues: [],
			history: [],
		});

		rest = {
			...rest,
			tokens: rest.tokens.claimOne((token) => token.index === selector.index).rest,
		};
	}
}

function flags(...texts: string[]): (token: AnyToken) => boolean {
	return (token) => token.type === 'flag' && texts.includes(token.text);
}

function stitch(before: AnyPhases, after: readonly AnyPhase[]): AnyPhases {
	if (after.length === 0) {
		return before;
	}

	const phases = [...before];
	const phase = phases.pop()!;
	const [next, ...rest] = after;

	phases.push({
		...phase,
		...next,
		model: {
			params: {
				...phase.model.params,
				...next.model.params,
			},
			steps: [...phase.model.steps, ...next.model.steps],
		},

		routes: [...phase.routes, ...next.routes],
		values: [...phase.values, ...next.values],
		envs: [...phase.envs, ...next.envs],
	});
	phases.push(...rest);

	return phases as unknown as AnyPhases;
}

function resolve(state: ParserState, segment: Segment): Outcome<AnyIntent> {
	const route = `/${segment.path.join('/')}` as RoutePath;
	const definition = segment.route;

	if (!definition.methods.includes(state.method)) {
		return {
			ok: false,
			code: 'method-not-allowed',
			route,
			definition,
			path: segment.path,
			method: state.method,
			allowed: definition.methods,
		};
	}

	const intent = {
		ok: true as const,
		route,
		definition,
		path: segment.path,
		literals: state.literals,
	};

	switch (state.method) {
		case 'help':
			return {
				...intent,
				method: 'help',
			};

		case 'version':
			return {
				...intent,
				method: 'version',
			};

		case 'execute':
			return {
				...intent,
				method: 'execute',
				model: state.models[route],
				models: state.models,
				issues: state.segments.flatMap((segment) => segment.issues),
			};
	}
}

function seed(route: AnyRoute): AnyRoute {
	return {
		...route,
		phases: [
			{
				model: {
					params: {},
					steps: [],
				},
				routes: [],
				values: [],
				envs: [],
			},
		],
	};
}

// oxlint-disable-next-line bombshell-dev/max-params -- Keep the existing internal call signature.
function replace<T>(items: readonly [T, ...T[]], index: number, value: T): [T, ...T[]] {
	const result = [...items] as [T, ...T[]];
	result[index] = value;
	return result;
}

function unprocessableContent(segment: Segment, issues: readonly Issue[]): UnprocessableContent {
	return {
		ok: false,
		code: 'unprocessable-content',
		route: segment.id,
		definition: segment.route,
		path: segment.path,
		issues: [...issues],
	};
}

function declared(segment: Segment): Set<string> {
	const names = new Set<string>();

	for (const phase of segment.history) {
		for (const name of Object.keys(phase.model.params)) {
			names.add(name);
		}
	}

	for (const name of Object.keys(segment.model)) {
		names.add(name);
	}

	return names;
}

function conflicts(names: readonly string[], earlier: ReadonlySet<string>): Issue[] {
	return names
		.filter((name) => earlier.has(name))
		.map((name) => ({
			message: 'already declared in an earlier phase',
			path: [name],
		}));
}

function unexpected(state: ParserState, segment: Segment): Issue[] {
	const members = new Set(segment.tokens.map((token) => token.index));

	return Array.from(state.rest.tokens)
		.filter((token) => members.has(token.index))
		.map((token) => ({
			message: `unexpected ${JSON.stringify(token.text)}`,
		}));
}
