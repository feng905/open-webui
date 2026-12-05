/**
 * ECharts helpers for rendering ```echarts fenced code blocks.
 *
 * The option is always JSON — it is never evaluated as JavaScript. Besides
 * parsing, this module enforces the safety boundary described in the plan:
 * tooltip HTML is disabled, external resource references are rejected, and
 * the input size / nesting / series / data point counts are bounded.
 *
 * This module must not statically import `echarts`; the runtime is loaded with
 * a dynamic import from `getECharts()` so the charting library stays out of the
 * initial bundle.
 */
import type { EChartsOption } from 'echarts';

export const MAX_CHART_BYTES = 256 * 1024;
export const MAX_SERIES = 50;
export const MAX_DATA_POINTS = 20000;
export const MAX_JSON_DEPTH = 24;
export const MAX_GRAPHIC_ELEMENTS = 100;

export const MIN_CHART_HEIGHT = 160;
export const MAX_CHART_HEIGHT = 1200;
export const DEFAULT_CHART_HEIGHT = 320;
export const DEFAULT_CHART_HEIGHT_MOBILE = 260;

/** Fence languages handled by EChartsRenderer. */
export const CHART_LANGUAGES = ['echarts', 'chart'];

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type ChartTheme = 'auto' | 'light' | 'dark';

export type ChartErrorCode =
	| 'too_large'
	| 'invalid_json'
	| 'invalid_structure'
	| 'too_many_series'
	| 'too_many_points'
	| 'too_deep'
	| 'custom_series'
	| 'external_resource'
	| 'invalid_option';

export type ChartParseResult =
	| {
			ok: true;
			option: EChartsOption;
			height: number;
			/** True when the source envelope set an explicit height. */
			heightExplicit: boolean;
			theme: ChartTheme;
	  }
	| { ok: false; error: string; code: ChartErrorCode };

export type ChartSanitizeResult = {
	option: EChartsOption;
	error?: string;
	code?: ChartErrorCode;
};

/**
 * Returns true when a fenced code block language should render as a chart.
 * Only the first word of the info string is considered, case-insensitively,
 * so `echarts title=...` and `ECHARTS` both work.
 */
export function isChartLanguage(lang: string | null | undefined): boolean {
	if (typeof lang !== 'string') return false;
	const language = lang.trim().toLowerCase().split(/\s+/)[0];
	return CHART_LANGUAGES.includes(language);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteLength(source: string): number {
	return new TextEncoder().encode(source).length;
}

/**
 * Walks the option, enforcing limits and rejecting anything that could trigger
 * an external request. `data:image/...` and `path://...` are the only allowed
 * resource references; built-in symbol names and plain colours pass through.
 */
function scanOption(
	value: unknown,
	path: string,
	depth: number,
	counters: { points: number; graphics: number },
	seen: WeakSet<object>
): { error: string; code: ChartErrorCode } | null {
	if (depth > MAX_JSON_DEPTH) {
		return { error: `Chart option nesting exceeds ${MAX_JSON_DEPTH} levels.`, code: 'too_deep' };
	}

	if (typeof value === 'string') {
		const text = value.trim();

		// data:image/..., image://data:image/... and path://... are
		// self-contained and allowed.
		if (
			text.startsWith('data:image/') ||
			text.startsWith('image://data:image/') ||
			text.startsWith('path://')
		) {
			return null;
		}

		if (/^image:\/\//i.test(text)) {
			return {
				error: `Chart option contains a disallowed external image reference at ${path}.`,
				code: 'external_resource'
			};
		}
		if (/javascript:/i.test(text) || /vbscript:/i.test(text)) {
			return {
				error: `Chart option contains a disallowed script URL at ${path}.`,
				code: 'external_resource'
			};
		}
		if (/url\s*\(/i.test(text)) {
			return {
				error: `Chart option contains a disallowed CSS url() reference at ${path}.`,
				code: 'external_resource'
			};
		}
		if (/https?:\/\//i.test(text) || text.startsWith('//')) {
			return {
				error: `Chart option contains a disallowed external URL at ${path}.`,
				code: 'external_resource'
			};
		}
		return null;
	}

	if (Array.isArray(value)) {
		if (seen.has(value)) return null;
		seen.add(value);
		for (let index = 0; index < value.length; index++) {
			const issue = scanOption(value[index], `${path}[${index}]`, depth + 1, counters, seen);
			if (issue) return issue;
		}
		return null;
	}

	if (isPlainObject(value)) {
		if (seen.has(value)) return null;
		seen.add(value);
		for (const [key, child] of Object.entries(value)) {
			if (FORBIDDEN_KEYS.has(key)) {
				return {
					error: `Chart option contains a forbidden key at ${path}.`,
					code: 'invalid_option'
				};
			}
			const childPath = path ? `${path}.${key}` : key;
			if (key === 'data' && Array.isArray(child)) {
				counters.points += child.length;
				if (counters.points > MAX_DATA_POINTS) {
					return {
						error: `Chart option exceeds the ${MAX_DATA_POINTS} data point limit.`,
						code: 'too_many_points'
					};
				}
			}
			if (key === 'source' && Array.isArray(child)) {
				counters.points += child.length;
				if (counters.points > MAX_DATA_POINTS) {
					return {
						error: `Chart option exceeds the ${MAX_DATA_POINTS} data point limit.`,
						code: 'too_many_points'
					};
				}
			}
			if (key === 'graphic' && Array.isArray(child)) {
				counters.graphics += child.length;
				if (counters.graphics > MAX_GRAPHIC_ELEMENTS) {
					return {
						error: `Chart option contains too many graphic elements.`,
						code: 'too_many_points'
					};
				}
			}
			const issue = scanOption(child, childPath, depth + 1, counters, seen);
			if (issue) return issue;
		}
	}

	return null;
}

function sanitizeTooltip(tooltip: unknown): void {
	const items = Array.isArray(tooltip) ? tooltip : [tooltip];
	for (const item of items) {
		if (!isPlainObject(item)) continue;
		// Canvas-rendered rich text tooltips cannot execute HTML.
		item.renderMode = 'richText';
		// String templates would be interpreted as HTML; JSON cannot express a
		// function formatter anyway, so drop it entirely.
		if (typeof item.formatter !== 'function') delete item.formatter;
		delete item.extraCssText;
		delete item.className;
	}
}

/**
 * Removes unsafe presentation features and validates resource references.
 * The returned option is safe to hand to `chart.setOption`.
 */
export function sanitizeChartOption(option: unknown): ChartSanitizeResult {
	if (!isPlainObject(option)) {
		return { option: {} as EChartsOption, error: 'Chart option must be an object.', code: 'invalid_option' };
	}

	const sanitized = option as Record<string, unknown>;

	sanitizeTooltip(sanitized.tooltip);

	// A background image is never required; drop it instead of rejecting the
	// whole chart. External image URLs are caught by the recursive scan below.
	const background = sanitized.backgroundColor;
	if (isPlainObject(background) && 'image' in background) {
		delete background.image;
		if (Object.keys(background).length === 0) delete sanitized.backgroundColor;
	}

	if (isPlainObject(sanitized.aria)) {
		sanitized.aria = { ...sanitized.aria, enabled: true };
	} else {
		sanitized.aria = { enabled: true };
	}

	const counters = { points: 0, graphics: 0 };
	const issue = scanOption(sanitized, '', 0, counters, new WeakSet());
	if (issue) {
		return { option: sanitized as EChartsOption, error: issue.error, code: issue.code };
	}

	return { option: sanitized as EChartsOption };
}

function normalizeHeight(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_CHART_HEIGHT;
	return Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Math.round(value)));
}

function normalizeTheme(value: unknown): ChartTheme {
	return value === 'light' || value === 'dark' ? value : 'auto';
}

function validateSeries(option: Record<string, unknown>): { error: string; code: ChartErrorCode } | null {
	const { series } = option;
	if (series === undefined) {
		return { error: 'Chart option is missing a series array.', code: 'invalid_structure' };
	}
	if (!Array.isArray(series)) {
		return { error: 'Chart option series must be an array.', code: 'invalid_structure' };
	}
	if (series.length === 0) {
		return { error: 'Chart option series must not be empty.', code: 'invalid_structure' };
	}
	if (series.length > MAX_SERIES) {
		return { error: `Chart option exceeds the ${MAX_SERIES} series limit.`, code: 'too_many_series' };
	}
	for (const item of series) {
		if (!isPlainObject(item)) {
			return { error: 'Each chart series must be an object.', code: 'invalid_structure' };
		}
		if (typeof item.type !== 'string' || !item.type.trim()) {
			return { error: 'Each chart series needs a type.', code: 'invalid_structure' };
		}
		if (item.type === 'custom') {
			return {
				error: 'Custom series require JavaScript renderItem functions and are not supported.',
				code: 'custom_series'
			};
		}
	}
	return null;
}

/**
 * Parses a fenced chart block. The payload may be a bare ECharts option or an
 * envelope `{ height, theme, option }`.
 */
export function parseChartOption(source: string): ChartParseResult {
	if (typeof source !== 'string') {
		return { ok: false, error: 'Chart source must be text.', code: 'invalid_structure' };
	}
	if (byteLength(source) > MAX_CHART_BYTES) {
		return {
			ok: false,
			error: `Chart option is larger than ${MAX_CHART_BYTES / 1024} KiB.`,
			code: 'too_large'
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(source);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, error: `Invalid JSON: ${detail}`, code: 'invalid_json' };
	}

	if (!isPlainObject(parsed)) {
		return { ok: false, error: 'Chart option must be a JSON object.', code: 'invalid_structure' };
	}

	let option: Record<string, unknown> = parsed;
	let height = DEFAULT_CHART_HEIGHT;
	let heightExplicit = false;
	let theme: ChartTheme = 'auto';

	const keys = Object.keys(parsed);
	const isEnvelope =
		isPlainObject(parsed.option) && keys.every((key) => ['option', 'height', 'theme'].includes(key));
	if (isEnvelope) {
		option = parsed.option as Record<string, unknown>;
		if (typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
			height = normalizeHeight(parsed.height);
			heightExplicit = true;
		}
		theme = normalizeTheme(parsed.theme);
	}

	const seriesIssue = validateSeries(option);
	if (seriesIssue) {
		return { ok: false, error: seriesIssue.error, code: seriesIssue.code };
	}

	const sanitized = sanitizeChartOption(option);
	if (sanitized.error) {
		return {
			ok: false,
			error: sanitized.error,
			code: sanitized.code ?? 'invalid_option'
		};
	}

	return { ok: true, option: sanitized.option, height, heightExplicit, theme };
}

/**
 * Best-effort completion of a partially streamed JSON snapshot. It only adds
 * quotes/brackets; it never evaluates the input. Returns null when no valid
 * prefix can be found.
 */
export function completePartialJson(source: string): string | null {
	if (typeof source !== 'string' || !source.trim()) return null;

	const commas: number[] = [];
	const closeAt = (prefix: string): string | null => {
		let inString = false;
		let escaped = false;
		const stack: string[] = [];
		for (let index = 0; index < prefix.length; index++) {
			const char = prefix[index];
			if (inString) {
				if (escaped) escaped = false;
				else if (char === '\\') escaped = true;
				else if (char === '"') inString = false;
				continue;
			}
			if (char === '"') inString = true;
			else if (char === '{') stack.push('}');
			else if (char === '[') stack.push(']');
			else if (char === '}' || char === ']') {
				if (stack[stack.length - 1] === char) stack.pop();
				else return null;
			}
		}
		let output = prefix;
		if (inString) {
			if (escaped) output = output.slice(0, -1);
			output += '"';
		}
		while (stack.length) output += stack.pop();
		return output;
	};

	// Record comma positions that are outside strings, for fallback truncation.
	{
		let inString = false;
		let escaped = false;
		for (let index = 0; index < source.length; index++) {
			const char = source[index];
			if (inString) {
				if (escaped) escaped = false;
				else if (char === '\\') escaped = true;
				else if (char === '"') inString = false;
				continue;
			}
			if (char === '"') inString = true;
			else if (char === ',') commas.push(index);
		}
	}

	const tryParse = (candidate: string | null): string | null => {
		if (!candidate) return null;
		try {
			JSON.parse(candidate);
			return candidate;
		} catch {
			return null;
		}
	};

	const closed = tryParse(closeAt(source));
	if (closed) return closed;

	// Walk backwards through safe comma positions, closing at each one.
	for (let index = commas.length - 1; index >= 0; index--) {
		const candidate = tryParse(closeAt(source.slice(0, commas[index])));
		if (candidate) return candidate;
	}

	return null;
}

/**
 * Loads ECharts once and registers only the pieces used by chat charts.
 * The returned promise is cached at module scope, so every renderer shares a
 * single registration and the library is only downloaded when a chart appears.
 */
let echartsPromise: Promise<typeof import('echarts/core')> | null = null;

export function getECharts(): Promise<typeof import('echarts/core')> {
	if (!echartsPromise) {
		echartsPromise = (async () => {
			const [echarts, charts, components, renderers] = await Promise.all([
				import('echarts/core'),
				import('echarts/charts'),
				import('echarts/components'),
				import('echarts/renderers')
			]);

			echarts.use([
				charts.BarChart,
				charts.LineChart,
				charts.PieChart,
				charts.ScatterChart,
				components.GridComponent,
				components.TooltipComponent,
				components.LegendComponent,
				components.TitleComponent,
				components.DatasetComponent,
				components.DataZoomComponent,
				components.MarkLineComponent,
				components.MarkPointComponent,
				components.MarkAreaComponent,
				components.GraphicComponent,
				components.AriaComponent,
				renderers.CanvasRenderer
			] as never[]);

			return echarts;
		})();
	}
	return echartsPromise;
}
