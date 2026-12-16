/**
 * 😵‍💫 This file has been vibe coded 😵‍💫
 */

import type { AnyParam } from './param.ts';
import type {
	AnyRoute,
	Help,
	Issue,
	MethodNotAllowed,
	RoutePath,
	UnprocessableContent,
	Version,
} from './types.ts';

export function printHelp<const H extends Help<RoutePath>>(intent: H): string {
	const route = intent.definition;
	const subject = title(intent);
	const heading = route.version ? `${subject} ${route.version}` : subject;
	const children = route.phases.flatMap((phase) => phase.routes);
	const args: Row[] = [];
	const options: Row[] = [];

	for (const param of params(route)) {
		const syntax = param.cli.syntax;
		if (!syntax) {
			continue;
		}

		const row: Row = [syntax.label, param.description];
		if (syntax.type === 'argument') {
			args.push(row);
		} else {
			options.push(row);
		}
	}

	let usage = [subject, '[OPTIONS]', ...args.map(([label]) => label)].join(' ');

	if (children.length > 0) {
		usage += route.methods.includes('execute') ? ' [COMMAND]' : ' <COMMAND>';
	}

	const lines = [heading];
	if (route.description) {
		lines.push(...wrap(route.description, width));
	}

	lines.push('', 'Usage:', `  ${usage}`);

	if (args.length > 0) {
		lines.push('', 'Arguments:', ...list(args));
	}

	if (children.length > 0) {
		lines.push('', 'Commands:', ...list(children.map((child) => [child.name, child.description])));
	}

	options.push(['-h, --help', 'Print help']);
	if (route.methods.includes('version')) {
		options.push(['-v, --version', 'Print version']);
	}

	lines.push('', 'Options:', ...list(options));

	return lines.join('\n');
}

export function printVersion<const V extends Version<RoutePath>>(intent: V): string {
	const version = intent.definition.version;
	if (!version) {
		// oxlint-disable-next-line bombshell-dev/no-generic-error -- Preserve the public TypeError for an invalid version intent.
		throw new TypeError(`route ${JSON.stringify(intent.route)} has no version`);
	}

	return `${title(intent)} ${version}`;
}

export function printErrors(result: MethodNotAllowed | UnprocessableContent): string {
	const subject = title(result);

	switch (result.code) {
		case 'method-not-allowed':
			return [
				`${subject} does not support ${result.method.toUpperCase()}`,
				'',
				'Available methods:',
				...result.allowed.map((method) => `  ${method.toUpperCase()}`),
			].join('\n');

		case 'unprocessable-content': {
			return result.issues.map(problem).join('\n');
		}
	}
}

type Row = readonly [label: string, description?: string];

function params(route: AnyRoute): AnyParam[] {
	return route.phases.flatMap((phase) => Object.values(phase.model.params) as AnyParam[]);
}

function title(intent: {
	readonly path: readonly string[];
	readonly definition: AnyRoute;
}): string {
	return intent.path.length > 0 ? intent.path.join(' ') : intent.definition.name;
}

function list(rows: readonly Row[]): string[] {
	const size = Math.max(...rows.map(([label]) => label.length));
	const available = Math.max(24, width - size - 4);
	const lines: string[] = [];

	for (const [label, description] of rows) {
		const prefix = `  ${label.padEnd(size)}`;
		if (!description) {
			lines.push(prefix.trimEnd());
			continue;
		}

		const [first, ...rest] = wrap(description, available);
		lines.push(`${prefix}  ${first}`);
		lines.push(...rest.map((line) => `${' '.repeat(size + 4)}${line}`));
	}

	return lines;
}

function wrap(text: string, size: number): string[] {
	const words = text.trim().split(/\s+/);
	const lines: string[] = [];
	let line = '';

	for (const word of words) {
		if (line.length === 0) {
			line = word;
		} else if (line.length + word.length + 1 <= size) {
			line += ` ${word}`;
		} else {
			lines.push(line);
			line = word;
		}
	}

	if (line) {
		lines.push(line);
	}

	return lines;
}

function problem(issue: Issue): string {
	const location = address(issue.path);
	return location ? `${location}: ${issue.message}` : message(issue.message);
}

function message(value: string): string {
	if (value.startsWith('unexpected ')) {
		const encoded = value.slice('unexpected '.length);

		try {
			const token = JSON.parse(encoded);
			if (typeof token === 'string') {
				return `unexpected: \`${token.replaceAll('`', '\\`')}\``;
			}
		} catch {
			// Keep non-JSON diagnostics intact.
		}
	}

	return value;
}

function address(path: Issue['path']): string | undefined {
	if (!path || path.length === 0) {
		return;
	}

	let result = '';

	for (const segment of path) {
		const key = typeof segment === 'object' && segment !== null ? segment.key : segment;

		if (typeof key === 'number') {
			result += `[${key}]`;
		} else if (typeof key === 'symbol') {
			result += `[${String(key)}]`;
		} else if (/^[A-Za-z_$][\w$]*$/.test(key)) {
			result += result ? `.${key}` : key;
		} else {
			result += `[${JSON.stringify(key)}]`;
		}
	}

	return result;
}

const width = 80;
