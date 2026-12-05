import { describe, expect, it } from 'vitest';
import {
	MAX_CHART_BYTES,
	MAX_DATA_POINTS,
	MAX_JSON_DEPTH,
	MAX_SERIES,
	completePartialJson,
	isChartLanguage,
	parseChartOption,
	sanitizeChartOption
} from './echarts';

const lineOption = {
	title: { text: 'Monthly sales' },
	tooltip: { trigger: 'axis' },
	xAxis: { type: 'category', data: ['Jan', 'Feb', 'Mar'] },
	yAxis: { type: 'value' },
	series: [{ type: 'line', data: [120, 200, 150] }]
};

const asText = (value: unknown) => JSON.stringify(value);

describe('isChartLanguage', () => {
	it('accepts the echarts and chart aliases', () => {
		expect(isChartLanguage('echarts')).toBe(true);
		expect(isChartLanguage('ECHARTS')).toBe(true);
		expect(isChartLanguage('chart')).toBe(true);
		expect(isChartLanguage('echarts title=demo')).toBe(true);
		expect(isChartLanguage('  Chart  ')).toBe(true);
	});

	it('rejects unrelated languages', () => {
		expect(isChartLanguage('mermaid')).toBe(false);
		expect(isChartLanguage('vega')).toBe(false);
		expect(isChartLanguage('javascript')).toBe(false);
		expect(isChartLanguage('')).toBe(false);
		expect(isChartLanguage(null)).toBe(false);
		expect(isChartLanguage(undefined)).toBe(false);
	});
});

describe('parseChartOption', () => {
	it('parses a bare ECharts option', () => {
		const result = parseChartOption(asText(lineOption));
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.option).toMatchObject({ series: [{ type: 'line' }] });
			expect(result.height).toBe(320);
			expect(result.heightExplicit).toBe(false);
			expect(result.theme).toBe('auto');
		}
	});

	it('parses the height/theme envelope', () => {
		const result = parseChartOption(
			asText({ height: 420, theme: 'dark', option: lineOption })
		);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.height).toBe(420);
			expect(result.heightExplicit).toBe(true);
			expect(result.theme).toBe('dark');
		}
	});

	it('clamps envelope heights and normalizes unknown themes', () => {
		const high = parseChartOption(asText({ height: 9999, option: lineOption }));
		const low = parseChartOption(asText({ height: 10, option: lineOption }));
		const badTheme = parseChartOption(asText({ theme: 'neon', option: lineOption }));
		expect(high.ok && high.height).toBe(1200);
		expect(low.ok && low.height).toBe(160);
		expect(badTheme.ok && badTheme.theme).toBe('auto');
	});

	it('rejects invalid JSON', () => {
		const result = parseChartOption('{ "series": [}');
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('invalid_json');
	});

	it('rejects top-level arrays and null', () => {
		expect(parseChartOption('[]').ok).toBe(false);
		expect(parseChartOption('null').ok).toBe(false);
		expect(parseChartOption('"text"').ok).toBe(false);
	});

	it('rejects a missing or invalid series array', () => {
		const missing = parseChartOption(asText({ title: { text: 'x' } }));
		const notArray = parseChartOption(asText({ series: { type: 'line' } }));
		const empty = parseChartOption(asText({ series: [] }));
		const noType = parseChartOption(asText({ series: [{ data: [1] }] }));
		expect(missing.ok).toBe(false);
		expect(notArray.ok).toBe(false);
		expect(empty.ok).toBe(false);
		expect(noType.ok).toBe(false);
	});

	it('rejects custom series that would need a renderItem function', () => {
		const result = parseChartOption(
			asText({ series: [{ type: 'custom', data: [1, 2, 3] }] })
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('custom_series');
	});

	it('rejects options over the byte limit', () => {
		const result = parseChartOption(
			asText({ ...lineOption, title: { text: 'x'.repeat(MAX_CHART_BYTES) } })
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('too_large');
	});

	it('rejects options over the series limit', () => {
		const series = Array.from({ length: MAX_SERIES + 1 }, () => ({
			type: 'line',
			data: [1]
		}));
		const result = parseChartOption(asText({ series }));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('too_many_series');
	});

	it('rejects options over the data point limit', () => {
		const result = parseChartOption(
			asText({ series: [{ type: 'line', data: new Array(MAX_DATA_POINTS + 1).fill(0) }] })
		);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('too_many_points');
	});

	it('rejects options nested deeper than the limit', () => {
		let nested: Record<string, unknown> = {};
		const root = nested;
		for (let depth = 0; depth < MAX_JSON_DEPTH + 5; depth++) {
			nested.child = {};
			nested = nested.child as Record<string, unknown>;
		}
		const result = parseChartOption(asText({ ...lineOption, extra: root }));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.code).toBe('too_deep');
	});
});

describe('sanitizeChartOption', () => {
	it('forces richText tooltips and strips string formatters and CSS', () => {
		const result = sanitizeChartOption({
			tooltip: {
				trigger: 'item',
				renderMode: 'html',
				formatter: '<img src=x onerror=alert(1)>',
				extraCssText: 'background:url(https://evil.example/x)',
				className: 'custom'
			},
			series: [{ type: 'pie', data: [1] }]
		});
		expect(result.error).toBeUndefined();
		const tooltip = (result.option as Record<string, unknown>).tooltip as Record<string, unknown>;
		expect(tooltip.renderMode).toBe('richText');
		expect(tooltip.formatter).toBeUndefined();
		expect(tooltip.extraCssText).toBeUndefined();
		expect(tooltip.className).toBeUndefined();
	});

	it('rejects external image symbols but allows data:image and path://', () => {
		const external = sanitizeChartOption({
			series: [{ type: 'scatter', symbol: 'image://https://evil.example/x.png', data: [1] }]
		});
		expect(external.error).toMatch(/external/i);

		const inline = sanitizeChartOption({
			series: [{ type: 'scatter', symbol: 'image://data:image/png;base64,AAAA', data: [1] }]
		});
		expect(inline.error).toBeUndefined();

		const path = sanitizeChartOption({
			series: [{ type: 'scatter', symbol: 'path://M0,0 L10,10', data: [1] }]
		});
		expect(path.error).toBeUndefined();
	});

	it('drops backgroundColor.image instead of requesting it', () => {
		const result = sanitizeChartOption({
			backgroundColor: { image: 'https://evil.example/bg.png' },
			series: [{ type: 'line', data: [1] }]
		});
		expect(result.error).toBeUndefined();
		expect((result.option as Record<string, unknown>).backgroundColor).toBeUndefined();
	});

	it('rejects external graphic images and url() references', () => {
		const graphic = sanitizeChartOption({
			graphic: [{ type: 'image', style: { image: 'https://evil.example/x.png' } }],
			series: [{ type: 'line', data: [1] }]
		});
		expect(graphic.error).toMatch(/external/i);

		const css = sanitizeChartOption({
			series: [{ type: 'line', data: [1], itemStyle: { color: 'url(https://evil.example/x)' } }]
		});
		expect(css.error).toMatch(/url\(\)/i);
	});

	it('rejects javascript: and protocol-relative URLs', () => {
		const script = sanitizeChartOption({
			series: [{ type: 'line', data: [1], label: { formatter: 'javascript:alert(1)' } }]
		});
		expect(script.error).toBeDefined();

		const relative = sanitizeChartOption({
			series: [{ type: 'line', data: [1], symbol: '//evil.example/x.png' }]
		});
		expect(relative.error).toBeDefined();
	});

	it('keeps normal colours and gradients intact', () => {
		const result = sanitizeChartOption({
			series: [
				{
					type: 'line',
					data: [1, 2, 3],
					itemStyle: {
						color: {
							type: 'linear',
							x: 0,
							y: 0,
							x2: 1,
							y2: 1,
							colorStops: [
								{ offset: 0, color: '#ffffff' },
								{ offset: 1, color: '#000000' }
							]
						}
					}
				}
			]
		});
		expect(result.error).toBeUndefined();
		const option = result.option as {
			series: Array<{ itemStyle: { color: { type: string } } }>;
		};
		expect(option.series[0].itemStyle.color.type).toBe('linear');
	});

	it('rejects non-object options and forbidden prototype keys', () => {
		expect(sanitizeChartOption(null).error).toBeDefined();
		const proto = sanitizeChartOption(
			JSON.parse('{"series":[{"type":"line","data":[1]}],"__proto__":{"polluted":true}}')
		);
		expect(proto.error).toBeDefined();
	});
});

describe('completePartialJson', () => {
	it('closes an unterminated object', () => {
		const completed = completePartialJson('{"series":[{"type":"line","data":[1,2');
		expect(completed).not.toBeNull();
		expect(() => JSON.parse(completed as string)).not.toThrow();
	});

	it('truncates a dangling key or value', () => {
		const completed = completePartialJson('{"series":[{"type":"line","data":[1,2],"name":');
		expect(completed).not.toBeNull();
		expect(() => JSON.parse(completed as string)).not.toThrow();
	});

	it('returns null for empty input', () => {
		expect(completePartialJson('')).toBeNull();
		expect(completePartialJson('   ')).toBeNull();
	});
});
