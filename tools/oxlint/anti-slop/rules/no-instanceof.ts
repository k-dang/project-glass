import { defineRule, type ESTree, type SourceCode, type Variable } from "@oxlint/plugins";

import { resolveVariable } from "../shared/scope.ts";

const builtinChecks = new Map([
	["Array", "`Array.isArray(value)`"],
	["Error", "`Predicate.isError(value)`"],
	["Date", "`Predicate.isDate(value)`"],
	["Map", "`Predicate.isMap(value)`"],
	["Set", "`Predicate.isSet(value)`"],
	["RegExp", "`Predicate.isRegExp(value)`"],
	["Promise", "`Predicate.isPromise(value)`"],
	["Uint8Array", "`Predicate.isUint8Array(value)`"],
	["Function", "`Predicate.isFunction(value)`"],
]);

/** A type-only import leaves no runtime binding, so the name still means the global at runtime. */
function isTypeOnlyImport(definition: Variable["defs"][number]): boolean {
	if (definition.type !== "ImportBinding") { return false; }
	const specifier = definition.node;
	const declaration = definition.parent;
	return (
		("importKind" in specifier && specifier.importKind === "type") ||
		(declaration !== null && "importKind" in declaration && declaration.importKind === "type")
	);
}

function globalName(sourceCode: SourceCode, right: ESTree.Expression): string | undefined {
	if (right.type !== "Identifier") { return undefined; }
	const variable = resolveVariable(sourceCode, right);
	return variable === null || variable.defs.every(isTypeOnlyImport) ? right.name : undefined;
}

/**
 * Ban `instanceof`, which breaks across realms and duplicated packages and hides which check the code means.
 * Global platform classes with no named predicate, such as `Element` and `Range`, are allowed.
 */
export const noInstanceofRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow instanceof against project and package classes and against builtins that have a named predicate; use Schema.is, tagged refinements, Predicate.isError or Array.isArray.",
		},
		messages: {
			instanceof:
				"Replace `instanceof` with a named check. Use `Schema.is(X)` for schemas and Schema.Class values, `Predicate.isTagged(value, tag)`, a `_tag` refinement, or `Schema.is` for tagged errors, `Predicate.isError` for unknown thrown values, and `Array.isArray`, `Predicate.isDate`, `Predicate.isMap`, and similar predicates for builtins.",
			builtin:
				"Replace `instanceof {{name}}` with {{check}}. `instanceof` fails for values from another realm or a duplicated package.",
		},
	},
	createOnce(context) {
		return {
			BinaryExpression(node) {
				if (node.operator !== "instanceof") { return; }
				const name = globalName(context.sourceCode, node.right);
				if (name === undefined) {
					context.report({ node, messageId: "instanceof" });
					return;
				}
				const check = builtinChecks.get(name);
				if (check === undefined) { return; }
				context.report({ node, messageId: "builtin", data: { name, check } });
			},
		};
	},
});
