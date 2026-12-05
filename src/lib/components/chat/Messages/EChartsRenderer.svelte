<script lang="ts">
	import { onMount, onDestroy, getContext, tick } from 'svelte';
	import type { Writable } from 'svelte/store';
	import type { i18n as i18nType } from 'i18next';
	import { copyToClipboard } from '$lib/utils';
	import { settings } from '$lib/stores';
	import { toast } from 'svelte-sonner';
	// file-saver ships no type declarations (same import as SVGPanZoom.svelte).
	// @ts-expect-error - untyped dependency
	import fileSaver from 'file-saver';
	const { saveAs } = fileSaver;

	import {
		completePartialJson,
		getECharts,
		parseChartOption,
		DEFAULT_CHART_HEIGHT,
		DEFAULT_CHART_HEIGHT_MOBILE,
		type ChartErrorCode,
		type ChartParseResult,
		type ChartTheme
	} from '$lib/utils/echarts';
	import type { EChartsOption } from 'echarts';
	import type { EChartsType } from 'echarts/core';

	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import Clipboard from '$lib/components/icons/Clipboard.svelte';
	import Download from '$lib/components/icons/Download.svelte';
	import ChevronUpDown from '$lib/components/icons/ChevronUpDown.svelte';

	const i18n = getContext<Writable<i18nType>>('i18n');

	export let id = '';
	export let code = '';
	/** The stream finished (message complete). */
	export let done = true;
	/** The fenced code block has a closing fence. */
	export let closed = true;
	export let renderSource = true;
	/** Search/preview contexts render the source only, never the chart runtime. */
	export let compact = false;

	const PROGRESSIVE_THROTTLE_MS = 200;
	// Compact placeholder height while a chart is still streaming. The full
	// chart height is only applied once a valid option is about to render.
	const PLACEHOLDER_HEIGHT = 96;

	let container: HTMLDivElement | null = null;
	let chart: EChartsType | null = null;
	let echartsModule: typeof import('echarts/core') | null = null;
	let lastOption: EChartsOption | null = null;

	let ready = false;
	let destroyed = false;
	let loading = false;
	let dark = false;

	let height = DEFAULT_CHART_HEIGHT;
	let theme: ChartTheme = 'auto';
	let errorMessage = '';
	let errorCode: ChartErrorCode | null = null;
	let sourceVisible = false;
	let copied = false;

	let lastCode = '';
	let lastClosed = false;
	let lastDone = false;
	let renderGeneration = 0;

	let partialTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingPartialCode = '';
	let resizeObserver: ResizeObserver | null = null;
	let themeObserver: MutationObserver | null = null;
	let resizeFrame = 0;

	$: isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
	$: progressive = ($settings?.progressiveCharts ?? true) && !compact;

	const errorTitle = (code: ChartErrorCode | null): string => {
		switch (code) {
			case 'too_large':
				return $i18n.t('Chart is too large to render');
			case 'external_resource':
				return $i18n.t('Chart contains a disallowed external resource');
			case 'too_many_points':
			case 'too_deep':
			case 'too_many_series':
				return $i18n.t('Chart is too complex to render');
			default:
				return $i18n.t('Failed to render chart');
		}
	};

	const resolvedTheme = (): string | undefined => {
		if (theme === 'dark') return 'dark';
		if (theme === 'light') return undefined;
		return dark ? 'dark' : undefined;
	};

	const ensureChart = async (): Promise<boolean> => {
		if (destroyed || !container) return false;
		if (!echartsModule) {
			loading = true;
			try {
				echartsModule = await getECharts();
			} catch {
				loading = false;
				errorMessage = $i18n.t('Failed to render chart');
				errorCode = 'invalid_option';
				return false;
			}
			loading = false;
		}
		if (destroyed || !container) return false;
		if (!chart) {
			chart = echartsModule.init(container, resolvedTheme(), { renderer: 'canvas' });
		}
		return true;
	};

	const applyOption = (option: EChartsOption, animate: boolean) => {
		if (!chart) return;
		const next: EChartsOption = {
			backgroundColor: 'transparent',
			...option,
			animation: animate ? (option.animation ?? true) : false
		};
		lastOption = next;
		try {
			chart.setOption(next, { notMerge: true, lazyUpdate: true });
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : String(error);
			errorCode = 'invalid_option';
		}
	};

	const applyParsed = async (parsed: ChartParseResult, animate: boolean, generation: number) => {
		if (!parsed.ok) {
			// Keep the previous chart while streaming; only the final attempt reports.
			return;
		}
		height = parsed.heightExplicit
			? parsed.height
			: isMobile
				? DEFAULT_CHART_HEIGHT_MOBILE
				: DEFAULT_CHART_HEIGHT;
		theme = parsed.theme;
		errorMessage = '';
		errorCode = null;

		// The error-only branch does not render the chart container. Wait for
		// Svelte to create it (and apply the height) before initializing.
		await tick();
		if (destroyed || !container) return;
		if (!(await ensureChart())) return;
		if (generation !== renderGeneration || destroyed) return;
		applyOption(parsed.option, animate);
	};

	const renderFinal = async (source: string, isDone: boolean) => {
		const generation = ++renderGeneration;
		cancelPartial();
		const parsed = parseChartOption(source);
		if (!parsed.ok) {
			errorMessage = parsed.error;
			errorCode = parsed.code;
			// A previous progressive render may still be on screen; leave it.
			return;
		}
		await applyParsed(parsed, isDone, generation);
	};

	const cancelPartial = () => {
		if (partialTimer) {
			clearTimeout(partialTimer);
			partialTimer = null;
		}
	};

	const runPartial = async () => {
		partialTimer = null;
		const source = pendingPartialCode;
		const completed = completePartialJson(source);
		if (!completed) return;
		const generation = ++renderGeneration;
		await applyParsed(parseChartOption(completed), false, generation);
	};

	const schedulePartial = (source: string) => {
		pendingPartialCode = source;
		if (partialTimer) return;
		partialTimer = setTimeout(runPartial, PROGRESSIVE_THROTTLE_MS);
	};

	const update = (source: string, isClosed: boolean, isDone: boolean) => {
		if (!ready) return;
		if (isClosed) {
			if (source === lastCode && lastClosed && isDone === lastDone) return;
			lastCode = source;
			lastClosed = true;
			lastDone = isDone;
			void renderFinal(source, isDone);
		} else {
			lastClosed = false;
			lastCode = source;
			if (!progressive) return;
			schedulePartial(source);
		}
	};

	$: if (ready) {
		update(code, closed, done);
	}

	const reinitialize = async () => {
		if (!chart || !lastOption) return;
		const previous = lastOption;
		chart.dispose();
		chart = null;
		if (await ensureChart()) {
			applyOption(previous, false);
		}
	};

	const handleResize = () => {
		if (resizeFrame) return;
		resizeFrame = requestAnimationFrame(() => {
			resizeFrame = 0;
			chart?.resize();
		});
	};

	const downloadPng = async () => {
		if (!chart) return;
		try {
			const url = chart.getDataURL({
				type: 'png',
				pixelRatio: 2,
				backgroundColor: dark ? '#0a0a0a' : '#fff'
			});
			const blob = await (await fetch(url)).blob();
			saveAs(blob, `chart-${id || 'open-webui'}.png`);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		}
	};

	const copySource = async () => {
		await copyToClipboard(code);
		copied = true;
		setTimeout(() => (copied = false), 1000);
	};

	onMount(() => {
		if (compact) return;
		ready = true;
		dark = document.documentElement.classList.contains('dark');

		if (container) {
			resizeObserver = new ResizeObserver(handleResize);
			resizeObserver.observe(container);
		}

		themeObserver = new MutationObserver(() => {
			const nextDark = document.documentElement.classList.contains('dark');
			if (nextDark === dark) return;
			dark = nextDark;
			void reinitialize();
		});
		themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

		update(code, closed, done);
	});

	onDestroy(() => {
		destroyed = true;
		renderGeneration++;
		cancelPartial();
		if (resizeFrame) cancelAnimationFrame(resizeFrame);
		resizeObserver?.disconnect();
		themeObserver?.disconnect();
		resizeObserver = null;
		themeObserver = null;
		if (chart) {
			chart.dispose();
			chart = null;
		}
		// Defensive: drop any instance ECharts may still associate with the DOM.
		try {
			if (container && echartsModule) echartsModule.getInstanceByDom(container)?.dispose();
		} catch {
			// ignore
		}
	});
</script>

{#if compact}
	<pre
		class="hljs p-4 px-5 overflow-x-auto rounded-2xl bg-base-0 dark:bg-base-1000 text-sm">{code}</pre
	>
{:else}
	<div class="relative w-full my-0.5">
		{#if errorMessage && !chart}
			<!-- Parse failed before any chart existed: render no chart box at all,
			     so the error card sits directly under the message content. -->
		{:else}
			<div
				bind:this={container}
				class="w-full rounded-2xl overflow-hidden"
				style="height:{chart ? height : PLACEHOLDER_HEIGHT}px"
				role="img"
				aria-label={$i18n.t('Chart')}
				data-echarts-chart
			></div>

			{#if !chart && !errorMessage}
				<div
					class="absolute inset-0 flex items-center justify-center rounded-2xl bg-base-50/60 dark:bg-base-900/60 text-sm text-base-500 dark:text-base-400"
				>
					{loading ? $i18n.t('Loading chart…') : $i18n.t('Generating chart…')}
				</div>
			{/if}
		{/if}

		{#if errorMessage}
			<div
				class="flex flex-col gap-2 border px-4 py-3 border-red-600/10 bg-red-600/10 rounded-2xl {chart
					? 'mt-2'
					: ''}"
			>
				<div class="text-sm text-red-600 dark:text-red-400">{errorTitle(errorCode)}</div>
				<div class="text-xs text-base-500 dark:text-base-400 break-words">{errorMessage}</div>
				{#if renderSource}
					<pre
						class="hljs max-h-64 overflow-auto rounded-xl bg-base-0 dark:bg-base-1000 p-3 text-xs">{code}</pre
					>
				{/if}
			</div>
		{/if}

		{#if chart && !errorMessage}
			<div class="buttons absolute top-2.5 right-2.5">
				<div class="flex gap-1">
					<Tooltip content={$i18n.t('Download as PNG')}>
						<button
							aria-label={$i18n.t('Download as PNG')}
							class="p-1.5 rounded-lg border border-base-100 dark:border-none dark:bg-base-850 hover:bg-base-50 dark:hover:bg-base-800 transition"
							on:click={downloadPng}
						>
							<Download className=" size-4" />
						</button>
					</Tooltip>

					{#if renderSource}
						<Tooltip content={copied ? $i18n.t('Copied') : $i18n.t('Copy to clipboard')}>
							<button
								aria-label={copied ? $i18n.t('Copied') : $i18n.t('Copy to clipboard')}
								class="p-1.5 rounded-lg border border-base-100 dark:border-none dark:bg-base-850 hover:bg-base-50 dark:hover:bg-base-800 transition"
								on:click={copySource}
							>
								<Clipboard className=" size-4" strokeWidth="1.5" />
							</button>
						</Tooltip>

						<Tooltip content={sourceVisible ? $i18n.t('Hide chart source') : $i18n.t('Show chart source')}>
							<button
								aria-label={sourceVisible ? $i18n.t('Hide chart source') : $i18n.t('Show chart source')}
								class="p-1.5 rounded-lg border border-base-100 dark:border-none dark:bg-base-850 hover:bg-base-50 dark:hover:bg-base-800 transition"
								on:click={() => (sourceVisible = !sourceVisible)}
							>
								<ChevronUpDown className=" size-4" />
							</button>
						</Tooltip>
					{/if}
				</div>
			</div>
		{/if}

		{#if sourceVisible && renderSource && !errorMessage}
			<pre
				class="hljs max-h-96 overflow-auto rounded-2xl bg-base-0 dark:bg-base-1000 p-4 px-5 text-xs mt-2">{code}</pre
			>
		{/if}
	</div>
{/if}
