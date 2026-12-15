export interface Token<T extends string> {
	type: T;
	index: number;
	text: string;
}
export type AnyToken = Word | Flag | Setter | Separator | Literal;

export interface Setter extends Token<'setter'> {
	nameText: string;
	valueText: string;
}

export interface Flag extends Token<'flag'> {
	flagText: string;
	flagType: 'short' | 'long';
}

export type Word = Token<'word'>;

export interface Separator extends Token<'separator'> {
	readonly text: '--';
}

export type Literal = Token<'literal'>;

export function tokenize(argv: string[]): readonly AnyToken[] {
	let quote = false;
	const tokens: AnyToken[] = [];

	for (let i = 0; i < argv.length; i++) {
		const index = i;
		const text = argv[i];
		if (quote) {
			tokens.push({ type: 'literal', index, text });
			continue;
		}
		if (text === '--') {
			tokens.push({ type: 'separator', index, text });
			quote = true;
			continue;
		}
		const matchSetter = setterMatch.exec(text);
		if (matchSetter?.groups) {
			const { nameText, valueText } = matchSetter.groups;
			tokens.push({ type: 'setter', index, text, nameText, valueText });
			continue;
		}
		const matchFlag = flagMatch.exec(text);
		if (matchFlag?.groups) {
			const { prefix, flagText } = matchFlag.groups;
			tokens.push({
				type: 'flag',
				index,
				text,
				flagText,
				flagType: prefix === '-' ? 'short' : 'long',
			});
			continue;
		}
		tokens.push({ type: 'word', index, text });
	}
	return tokens;
}

const flagMatch = /^(?<prefix>--?)(?<flagText>[^-=\s][^=\s]*)$/;

const setterMatch = /^--(?<nameText>[^-=\s][^=\s]*)=(?<valueText>[\s\S]*)$/;
