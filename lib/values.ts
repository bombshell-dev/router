import type { Maybe } from './maybe.ts';
import { brand, type IdentityElement } from './pipeline.ts';
import type { AnyRoute, RoutePath } from './types.ts';

export type ValueSource = {
	name: string;
	value: unknown;
};

export function withValues(values: readonly ValueSource[]): IdentityElement<AnyRoute> {
	return brand<IdentityElement<AnyRoute>>((route: AnyRoute) => {
		const phases = [...route.phases];
		const phase = phases.pop()!;
		phases.push({
			...phase,
			values: phase.values.concat(values),
		});
		return {
			...route,
			phases,
		};
	});
}

export type ValueClaim = {
	result: Maybe<{
		source: string;
		address: readonly string[];
		value: unknown;
	}>;
	rest: Values;
};

export class Values {
	mounts: Map<RoutePath, ValueSource[]>;
	claims: Set<ClaimId>;

	constructor(mounts: Map<RoutePath, ValueSource[]> = new Map(), claims: Set<ClaimId> = new Set()) {
		this.mounts = mounts;
		this.claims = claims;
	}

	mount(path: readonly string[], sources: readonly ValueSource[]): Values {
		if (sources.length === 0) {
			return this;
		}
		const id = routeId(path);

		return new Values(
			new Map([...this.mounts.entries(), [id, (this.mounts.get(id) ?? []).concat(sources)]]),
			this.claims,
		);
	}

	claim({ route, address }: ClaimOptions): ValueClaim {
		const id = claimId([...route, ...address]);
		const nope: ValueClaim = { result: { exists: false }, rest: this };
		if (this.claims.has(id)) {
			return nope;
		}

		for (let end = route.length; end >= 0; end--) {
			const mountId = routeId(route.slice(0, end));
			const sources = this.mounts.get(mountId) ?? [];
			for (const { name, value } of sources) {
				const result = find(value, [...route.slice(end), ...address]);
				if (result.exists) {
					const rest = new Values(this.mounts, new Set([...this.claims, id]));
					return {
						result: {
							exists: true,
							value: {
								source: name,
								address,
								value: result.value,
							},
						},
						rest,
					};
				}
			}
		}
		return nope;
	}
}

export interface ClaimOptions {
	route: readonly string[];
	address: readonly string[];
}

type ClaimId = string;

function routeId(address: readonly string[]): RoutePath {
	return `/${address.join('/')}`;
}

function claimId(address: readonly string[]): ClaimId {
	return JSON.stringify(address);
}

function find(value: unknown, path: readonly string[]): Maybe<unknown> {
	let current: unknown = value;

	for (const key of path) {
		if (
			current === null ||
			(typeof current !== 'object' && typeof current !== 'function') ||
			!Object.hasOwn(current, key)
		) {
			return { exists: false };
		}

		current = (current as Record<string, unknown>)[key];
	}

	return {
		exists: true,
		value: current,
	};
}
