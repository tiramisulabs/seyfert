import { builtinModules } from 'node:module';
import { posix as path } from 'node:path';
import { parseSync } from 'oxc-parser';

// Bun includes non-Node compatibility shims (such as `ws` and `undici`) in `builtinModules`.
const NON_NODE_BUILTINS = new Set(['ws', 'undici', 'detect-libc']);
const NODE_BUILTINS = new Set(
	builtinModules.filter(name => !name.startsWith('node:') && !name.startsWith('bun') && !NON_NODE_BUILTINS.has(name)),
);

export const ADAPTER_STORAGE_METHODS = new Set([
	'get',
	'bulkGet',
	'set',
	'bulkSet',
	'patch',
	'bulkPatch',
	'increment',
	'values',
	'remove',
	'bulkRemove',
	'scan',
	'keys',
	'count',
	'flush',
	'addToRelationship',
	'bulkAddToRelationShip',
	'removeToRelationship',
	'removeRelationship',
	'getToRelationship',
	'contains',
]);

export const CACHE_MUTATION_METHODS = new Set([
	'set',
	'setIfNI',
	'patch',
	'remove',
	'removeIfNI',
	'bulkSet',
	'bulkPatch',
	'bulkRemove',
	'flush',
	'onPacket',
	'incrementMemberCount',
]);

const EXTENSIONED_RELATIVE_RE = /^\.\.?\/.*\.(?:[cm]?[jt]s)$/;
const RAW_FETCH_ALLOWED = new Set(['src/api/api.ts', 'src/builders/Attachment.ts']);
const CONSOLE_ALLOWED = new Set(['src/common/it/logger.ts', 'src/common/it/utils.ts']);
const TS_SUPPRESSION_RE = /^@ts-(expect-error|ignore)\b(.*)$/;

export const RULES = {
	'no-bare-node-builtin': 'Node built-ins in src/ must use the node: specifier.',
	'no-extensioned-relative-import': 'Relative imports in src/ must omit file extensions.',
	'no-raw-fetch': 'Discord REST operations must go through ApiHandler and shorters instead of raw fetch or axios.',
	'no-console': 'Library code in src/ must use the owning logger or client.debugger instead of console.*.',
	'no-cache-adapter-bypass':
		'Cache resources own adapter storage access; other subsystems must not call cache.adapter storage methods directly.',
	'no-cache-mutation-in-hooks': 'Gateway hooks transform payloads only; cache mutation belongs to Cache.onPacket().',
	'no-builders-importing-components':
		'Outbound builders (src/builders/) must stay separate from received components (src/components/).',
	'no-types-importing-runtime':
		'Discord wire/REST/gateway type definitions (src/types/) must not import runtime subsystems.',
	'no-chained-type-assertion': 'Do not chain type assertions (as unknown as / as any as) to silence type checks.',
	'no-unexplained-ts-suppression':
		'TypeScript suppressions (@ts-expect-error / @ts-ignore) must explain the invariant.',
};

const lineBreaksOf = text => {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) starts.push(i + 1);
	}
	return starts;
};

const lineAt = (starts, offset) => {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (starts[mid] <= offset) lo = mid + 1;
		else hi = mid - 1;
	}
	return hi + 1;
};

const unwrapParens = node => {
	let current = node;
	while (current?.type === 'ParenthesizedExpression') current = current.expression;
	return current;
};

const isMemberProperty = (node, name) =>
	node?.type === 'MemberExpression' &&
	!node.computed &&
	node.property?.type === 'Identifier' &&
	node.property.name === name;

const hasCacheChain = node => {
	let current = unwrapParens(node);
	while (current) {
		if (isMemberProperty(current, 'cache')) return true;
		if (current.type === 'MemberExpression') {
			current = unwrapParens(current.object);
			continue;
		}
		if (current.type === 'ChainExpression') {
			current = unwrapParens(current.expression);
			continue;
		}
		break;
	}
	return false;
};

const isCacheAdapterObject = node => {
	const unwrapped = unwrapParens(node);
	if (unwrapped?.type === 'ChainExpression') return isCacheAdapterObject(unwrapped.expression);
	if (!isMemberProperty(unwrapped, 'adapter')) return false;
	const owner = unwrapParens(unwrapped.object);
	return isMemberProperty(owner, 'cache') || (owner?.type === 'Identifier' && owner.name === 'cache');
};

const isTypeOnlyImport = node =>
	node.importKind === 'type' ||
	(Array.isArray(node.specifiers) &&
		node.specifiers.length > 0 &&
		node.specifiers.every(spec => spec.importKind === 'type'));

const isTypeOnlyExport = node =>
	node.exportKind === 'type' ||
	(Array.isArray(node.specifiers) &&
		node.specifiers.length > 0 &&
		node.specifiers.every(spec => spec.exportKind === 'type'));

const collectPatternNames = (pattern, into) => {
	if (!pattern) return;
	switch (pattern.type) {
		case 'Identifier':
			into.add(pattern.name);
			return;
		case 'AssignmentPattern':
			collectPatternNames(pattern.left, into);
			return;
		case 'RestElement':
			collectPatternNames(pattern.argument, into);
			return;
		case 'ArrayPattern':
			for (const elem of pattern.elements) collectPatternNames(elem, into);
			return;
		case 'ObjectPattern':
			for (const prop of pattern.properties) {
				if (prop.type === 'RestElement') collectPatternNames(prop.argument, into);
				else collectPatternNames(prop.value, into);
			}
			return;
		default:
			return;
	}
};

const collectBlockDecls = (statements, into) => {
	if (!Array.isArray(statements)) return;
	for (const stmt of statements) {
		if (!stmt) continue;
		if (stmt.type === 'VariableDeclaration') {
			for (const decl of stmt.declarations) collectPatternNames(decl.id, into);
		} else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id?.name) {
			into.add(stmt.id.name);
		}
	}
};

const extractValueImportNames = program => {
	const names = new Set();
	for (const stmt of program.body) {
		if (stmt.type !== 'ImportDeclaration' || isTypeOnlyImport(stmt)) continue;
		for (const spec of stmt.specifiers ?? []) {
			if (spec.importKind === 'type') continue;
			if (spec.local?.name) names.add(spec.local.name);
		}
	}
	return names;
};

const normalizeFile = file => file.replaceAll('\\', '/');

export const warningsIn = (rawFile, text) => {
	const file = normalizeFile(rawFile);
	const parsed = parseSync(file, text, { sourceType: 'module' });
	const starts = lineBreaksOf(text);
	const warnings = [];
	const inSrc = file.startsWith('src/');
	const inBuilders = file.startsWith('src/builders/');
	const inTypes = file.startsWith('src/types/');
	const inHooks = file.startsWith('src/events/hooks/');
	const inCache = file.startsWith('src/cache/');

	const addRange = (start, end, rule, message) => {
		warnings.push({
			start: lineAt(starts, start),
			end: lineAt(starts, Math.max(start, end - 1)),
			rule,
			message,
		});
	};

	const report = (node, rule, message) => addRange(node.start, node.end, rule, message);

	for (const comment of parsed.comments ?? []) {
		const body = comment.value.trim();
		const match = TS_SUPPRESSION_RE.exec(body);
		if (!match) continue;
		const reason = match[2].replace(/^[\s:;-]+/, '').trim();
		if (reason.length === 0) {
			addRange(
				comment.start,
				comment.end,
				'no-unexplained-ts-suppression',
				`Bare @ts-${match[1]} without explanation: explain the invariant (or fix the type).`,
			);
		}
	}

	const scopes = [extractValueImportNames(parsed.program)];
	collectBlockDecls(parsed.program.body, scopes[0]);

	const isDeclared = name => {
		for (let i = scopes.length - 1; i >= 0; i--) {
			if (scopes[i].has(name)) return true;
		}
		return false;
	};

	const isGlobalIdentifier = (node, name) => node?.type === 'Identifier' && node.name === name && !isDeclared(name);

	const isGlobalOwner = node =>
		isGlobalIdentifier(node, 'globalThis') || isGlobalIdentifier(node, 'window') || isGlobalIdentifier(node, 'self');

	const isGlobalCallTarget = (callee, name) => {
		const target = unwrapParens(callee);
		if (isGlobalIdentifier(target, name)) return true;
		return isMemberProperty(target, name) && isGlobalOwner(unwrapParens(target.object));
	};

	const checkModuleSpecifier = (node, specifier, isTypeOnly) => {
		if (typeof specifier !== 'string') return;
		if (inSrc && NODE_BUILTINS.has(specifier)) {
			report(
				node,
				'no-bare-node-builtin',
				`Import Node built-in "${specifier}" with the "node:" prefix ("node:${specifier}").`,
			);
		}
		if (inSrc && EXTENSIONED_RELATIVE_RE.test(specifier)) {
			report(
				node,
				'no-extensioned-relative-import',
				`Relative import "${specifier}" in src/ must omit the file extension.`,
			);
		}
		if (inSrc && !RAW_FETCH_ALLOWED.has(file) && (specifier === 'axios' || specifier.startsWith('axios/'))) {
			report(node, 'no-raw-fetch', 'Do not import axios in src/; route Discord HTTP requests through ApiHandler.');
		}
		if (inBuilders && specifier.startsWith('.')) {
			const resolved = path.normalize(path.join(path.dirname(file), specifier));
			if (resolved === 'src/components' || resolved.startsWith('src/components/')) {
				report(
					node,
					'no-builders-importing-components',
					'Outbound builders (src/builders/) must not import received components (src/components/).',
				);
			}
		}
		if (inTypes && specifier.startsWith('.')) {
			const resolved = path.normalize(path.join(path.dirname(file), specifier));
			const insideTypes = resolved === 'src/types' || resolved.startsWith('src/types/');
			const commonTypeOnly = isTypeOnly && (resolved === 'src/common' || resolved.startsWith('src/common/'));
			if (!insideTypes && !commonTypeOnly) {
				report(
					node,
					'no-types-importing-runtime',
					`Wire type module "${file}" must not import outside src/types/ ("${specifier}").`,
				);
			}
		}
	};

	const visit = node => {
		if (!node || typeof node !== 'object') return;

		if (node.type === 'ImportDeclaration') {
			checkModuleSpecifier(node.source, node.source?.value, isTypeOnlyImport(node));
			return;
		}
		if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
			if (node.source) {
				checkModuleSpecifier(node.source, node.source.value, isTypeOnlyExport(node));
			}
		}
		if (node.type === 'ImportExpression') {
			const arg = unwrapParens(node.source);
			if (arg?.type === 'Literal' && typeof arg.value === 'string') {
				checkModuleSpecifier(arg, arg.value, false);
			}
		}

		if (node.type === 'TSAsExpression' && inSrc) {
			const inner = unwrapParens(node.expression);
			if (inner?.type === 'TSAsExpression') {
				report(
					node,
					'no-chained-type-assertion',
					'Avoid chained type assertions (e.g. `as unknown as T`); fix the underlying type or narrow properly.',
				);
			}
		}

		if (node.type === 'CallExpression') {
			const callee = unwrapParens(node.callee);
			if (inSrc && callee?.type === 'Identifier' && callee.name === 'require' && node.arguments.length === 1) {
				const arg = unwrapParens(node.arguments[0]);
				if (arg?.type === 'Literal' && typeof arg.value === 'string') {
					checkModuleSpecifier(arg, arg.value, false);
				}
			}
			if (inSrc && !RAW_FETCH_ALLOWED.has(file) && isGlobalCallTarget(callee, 'fetch')) {
				report(
					node,
					'no-raw-fetch',
					'Do not call raw fetch() outside src/api/api.ts; expose Discord REST operations through ApiHandler and shorters.',
				);
			}
			if (
				inSrc &&
				!CONSOLE_ALLOWED.has(file) &&
				callee?.type === 'MemberExpression' &&
				(isGlobalIdentifier(unwrapParens(callee.object), 'console') ||
					(isMemberProperty(unwrapParens(callee.object), 'console') &&
						isGlobalOwner(unwrapParens(callee.object.object))))
			) {
				report(node, 'no-console', 'Use the owning logger or client.debugger instead of console.* in src/.');
			}
			if (
				inSrc &&
				!inCache &&
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				ADAPTER_STORAGE_METHODS.has(callee.property.name) &&
				isCacheAdapterObject(callee.object)
			) {
				report(
					node,
					'no-cache-adapter-bypass',
					`Do not call cache.adapter.${callee.property.name}() outside src/cache/; go through the owning cache resource.`,
				);
			}
			if (
				inHooks &&
				callee?.type === 'MemberExpression' &&
				!callee.computed &&
				callee.property?.type === 'Identifier' &&
				CACHE_MUTATION_METHODS.has(callee.property.name) &&
				hasCacheChain(callee.object)
			) {
				report(
					node,
					'no-cache-mutation-in-hooks',
					`Gateway hook must not mutate cache via .${callee.property.name}(); Cache.onPacket() owns cache writes.`,
				);
			}
		}

		const isFunction =
			node.type === 'FunctionDeclaration' ||
			node.type === 'FunctionExpression' ||
			node.type === 'ArrowFunctionExpression';
		const isBlock = node.type === 'BlockStatement';
		const isCatch = node.type === 'CatchClause';
		const isFor = node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement';

		if (isFunction || isBlock || isCatch || isFor) {
			const scope = new Set();
			if (isFunction) {
				if (node.id?.name) scope.add(node.id.name);
				for (const param of node.params ?? []) collectPatternNames(param, scope);
			}
			if (isBlock) collectBlockDecls(node.body, scope);
			if (isCatch && node.param) collectPatternNames(node.param, scope);
			if (isFor) {
				const init = node.init ?? node.left;
				if (init?.type === 'VariableDeclaration') {
					for (const decl of init.declarations) collectPatternNames(decl.id, scope);
				}
			}
			scopes.push(scope);
			visitChildren(node);
			scopes.pop();
			return;
		}

		visitChildren(node);
	};

	const visitChildren = node => {
		for (const key of Object.keys(node)) {
			if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
			const value = node[key];
			if (Array.isArray(value)) {
				for (const item of value) {
					if (item && typeof item.type === 'string') visit(item);
				}
			} else if (value && typeof value.type === 'string') {
				visit(value);
			}
		}
	};

	visit(parsed.program);
	return warnings.sort((a, b) => a.start - b.start || a.rule.localeCompare(b.rule));
};
