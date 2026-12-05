const PAGE_WIDTH_MM = 210; // A4
const PAGE_HEIGHT_MM = 297; // A4

// Draws one page at a time so no canvas exceeds the browser's size limit.
// The element must be a direct child of the body.
export const saveElementPdf = async (
	element: HTMLElement,
	filename: string,
	{
		width = 800,
		windowWidth,
		windowHeight,
		pageBreakSelector
	}: {
		width?: number;
		windowWidth?: number;
		windowHeight?: number;
		pageBreakSelector?: string;
	} = {}
) => {
	const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([
		import('jspdf'),
		import('html2canvas-pro')
	]);

	const isDarkMode = document.documentElement.classList.contains('dark');
	const pdf = new jsPDF('p', 'mm', 'a4');

	const pagePixelHeight = Math.floor((width * PAGE_HEIGHT_MM) / PAGE_WIDTH_MM);
	const { top: rootTop, height } = element.getBoundingClientRect();
	const contentHeight = Math.ceil(height);
	const pageBreaks = pageBreakSelector
		? Array.from(element.querySelectorAll(pageBreakSelector))
				.slice(1)
				.map((pageElement) => Math.floor(pageElement.getBoundingClientRect().top - rootTop))
		: [];

	const blocks: { element: Element; top: number; bottom: number }[] = [];
	const trackedElements = new Set<Element>();
	const collectBlocks = (current: Element) => {
		const children = Array.from(current.children);
		const splittable =
			children.length > 0 &&
			(getComputedStyle(current).display === 'contents' ||
				(current.getBoundingClientRect().height > pagePixelHeight / 4 &&
					!Array.from(current.childNodes).some(
						(childNode) => childNode.nodeType === Node.TEXT_NODE && childNode.textContent?.trim()
					) &&
					children.every((child) => !getComputedStyle(child).display.startsWith('inline'))));

		if (current !== element) trackedElements.add(current);

		if (splittable) {
			children.forEach(collectBlocks);
		} else {
			const { top, bottom } = current.getBoundingClientRect();
			blocks.push({ element: current, top: top - rootTop, bottom: bottom - rootTop });
		}
	};
	collectBlocks(element);

	element.setAttribute('data-pdf-root', '');

	let offsetY = 0;
	let page = 0;

	while (offsetY < contentHeight) {
		const nextPageBreak = pageBreaks.find((top) => top > offsetY) ?? contentHeight;
		const sliceHeight = Math.min(pagePixelHeight, nextPageBreak - offsetY);
		const sliceBlocks = blocks.filter(
			(block) => block.bottom > offsetY && block.top < offsetY + sliceHeight
		);

		const keptElements = new Set<Element>();
		for (const block of sliceBlocks) {
			for (
				let current: Element | null = block.element;
				current && current !== element;
				current = current.parentElement
			) {
				keptElements.add(current);
			}
		}

		const anchor = sliceBlocks.find((block) => block.bottom > block.top);
		anchor?.element.setAttribute('data-pdf-anchor', '');

		const canvas = await html2canvas(element, {
			backgroundColor: isDarkMode ? '#000' : '#fff',
			useCORS: true,
			logging: false,
			scale: 2, // increase resolution
			width,
			windowWidth,
			windowHeight,
			height: sliceHeight,
			y: offsetY,
			ignoreElements: (current) =>
				(current.parentElement === document.body &&
					current !== element &&
					!['STYLE', 'LINK'].includes(current.tagName)) ||
				(trackedElements.has(current) && !keptElements.has(current)),
			onclone: (clonedDocument) => {
				const clonedRoot = clonedDocument.querySelector('[data-pdf-root]');
				const clonedAnchor = clonedDocument.querySelector('[data-pdf-anchor]');
				if (!anchor || !clonedRoot || !clonedAnchor) return;

				const spacer = clonedDocument.createElement('div');
				clonedRoot.prepend(spacer);

				let spacerHeight = 0;
				for (let pass = 0; pass < 2; pass++) {
					spacerHeight +=
						anchor.top -
						(clonedAnchor.getBoundingClientRect().top - clonedRoot.getBoundingClientRect().top);
					spacer.style.height = `${spacerHeight}px`;
				}
			}
		});

		anchor?.element.removeAttribute('data-pdf-anchor');

		if (page > 0) pdf.addPage();

		if (isDarkMode) {
			pdf.setFillColor(0, 0, 0);
			pdf.rect(0, 0, PAGE_WIDTH_MM, PAGE_HEIGHT_MM, 'F'); // black bg
		}

		pdf.addImage(
			canvas.toDataURL('image/jpeg', 0.7),
			'JPEG',
			0,
			0,
			PAGE_WIDTH_MM,
			(sliceHeight * PAGE_WIDTH_MM) / width
		);

		offsetY += sliceHeight;
		page++;
	}

	pdf.save(filename);
};

// Resolves once the element has not changed for a second, or after 10 seconds.
const waitForRender = (element: HTMLElement) =>
	new Promise<void>((resolve) => {
		const done = () => {
			observer.disconnect();
			resolve();
		};
		let timer = setTimeout(done, 1000);
		const observer = new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(done, 1000);
		});
		observer.observe(element, { childList: true, subtree: true });
		setTimeout(done, 10000);
	});

// The export tree is mounted off-screen (position:fixed; left:-10000px). Keep it
// laid out rather than display:none so ECharts canvases have a real size, and
// make sure virtualized messages are measurable before cloning.
const revealVirtualizedContent = (container: HTMLElement) => {
	const elements = Array.from(container.querySelectorAll<HTMLElement>('.message-virtualized'));
	const previous = elements.map((element) => element.style.contentVisibility);
	elements.forEach((element) => (element.style.contentVisibility = 'visible'));
	return () => {
		elements.forEach((element, index) => {
			element.style.contentVisibility = previous[index];
		});
	};
};

// If a caller passes a hidden container, give it a measurable off-screen layout
// for the duration of the export. Returns a restore callback.
const ensureMeasurableLayout = (container: HTMLElement) => {
	if (container.getBoundingClientRect().width > 0) return () => {};

	const saved: Array<{
		element: HTMLElement;
		display: string;
		position: string;
		left: string;
		top: string;
		width: string;
	}> = [];
	let node: HTMLElement | null = container;
	while (node && node !== document.body) {
		if (getComputedStyle(node).display === 'none') {
			saved.push({
				element: node,
				display: node.style.display,
				position: node.style.position,
				left: node.style.left,
				top: node.style.top,
				width: node.style.width
			});
			node.style.display = 'block';
			node.style.position = 'fixed';
			node.style.left = '-10000px';
			node.style.top = '0';
			node.style.width = '800px';
		}
		node = node.parentElement;
	}
	if (!saved.some((entry) => entry.element === container)) {
		saved.push({
			element: container,
			display: container.style.display,
			position: container.style.position,
			left: container.style.left,
			top: container.style.top,
			width: container.style.width
		});
		container.style.width = '800px';
	}
	return () => {
		for (const entry of saved) {
			entry.element.style.display = entry.display;
			entry.element.style.position = entry.position;
			entry.element.style.left = entry.left;
			entry.element.style.top = entry.top;
			entry.element.style.width = entry.width;
		}
	};
};

// Wait until every ECharts canvas has been laid out and drawn. Without this the
// clone can contain empty or undersized canvases (e.g. a chart initialized
// inside a hidden tree, where ECharts falls back to a 100px-wide canvas).
const waitForChartCanvases = async (container: HTMLElement, timeout = 3000) => {
	const chartRoots = Array.from(container.querySelectorAll<HTMLElement>('[data-echarts-chart]'));
	if (chartRoots.length === 0) return;

	const isReady = () =>
		chartRoots.every((root) => {
			const rootWidth = root.getBoundingClientRect().width;
			if (rootWidth <= 0) return false;
			const canvases = Array.from(root.querySelectorAll('canvas'));
			return (
				canvases.length > 0 &&
				canvases.every((canvas) => {
					const rect = canvas.getBoundingClientRect();
					return (
						rect.width > 0 &&
						rect.height > 0 &&
						canvas.width >= Math.floor(rootWidth * 0.75)
					);
				})
			);
		});

	const start = performance.now();
	while (performance.now() - start < timeout) {
		if (isReady()) {
			// Let ECharts finish the resize redraw before the bitmap is read.
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	console.warn('PDF export: chart canvas was not ready in time.');
};

export const saveChatPdf = async (container: HTMLElement, filename: string) => {
	// Equations, diagrams, and multi-model responses render after the messages mount.
	await waitForRender(container);

	const restoreLayout = ensureMeasurableLayout(container);
	const restoreVirtualized = revealVirtualizedContent(container);
	try {
		await waitForChartCanvases(container);

		const element = container.cloneNode(true) as HTMLElement;
		element.classList.add('text-base-1000', 'dark:text-base-0');
		Object.assign(element.style, { width: '800px', position: 'absolute', left: '-9999px' });

		// A cloned <canvas> carries no bitmap, so charts (ECharts) would export blank.
		// Replace every cloned canvas with an <img> built from the live canvas pixels.
		const liveCanvases = Array.from(container.querySelectorAll('canvas'));
		const clonedCanvases = Array.from(element.querySelectorAll('canvas'));
		const chartImages: HTMLImageElement[] = [];
		liveCanvases.forEach((canvas, index) => {
			const target = clonedCanvases[index];
			if (!target || canvas.width === 0 || canvas.height === 0) return;
			try {
				const image = document.createElement('img');
				image.src = canvas.toDataURL('image/png');
				image.className = target.className;
				const { width, height } = canvas.getBoundingClientRect();
				image.style.cssText = target.style.cssText;
				image.style.width = `${width}px`;
				image.style.height = `${height}px`;
				target.replaceWith(image);
				chartImages.push(image);
			} catch {
				// Ignore canvases that cannot be read (e.g. tainted by external images).
			}
		});

		const setStyle = (selector: string, style: Partial<CSSStyleDeclaration>) =>
			element
				.querySelectorAll<HTMLElement>(selector)
				.forEach((child) => Object.assign(child.style, style));
		setStyle('.message-virtualized', { contentVisibility: 'visible' });
		setStyle('.buttons', { opacity: '0' });
		setStyle('pre code', { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' });
		setStyle('[id^="responses-container-"]', { flexDirection: 'column', paddingRight: '8px' });

		document.body.appendChild(element);
		try {
			// Data-URL images still decode asynchronously; html2canvas must not run first.
			await Promise.all(chartImages.map((image) => image.decode().catch(() => {})));
			await saveElementPdf(element, filename);
		} finally {
			element.remove();
		}
	} finally {
		restoreVirtualized();
		restoreLayout();
	}
};

export const saveTextPdf = async (text: string, filename: string) => {
	const { default: jsPDF } = await import('jspdf');
	const doc = new jsPDF();

	// Margins
	const left = 15;
	const top = 20;
	const right = 15;
	const bottom = 20;

	const pageWidth = doc.internal.pageSize.getWidth();
	const pageHeight = doc.internal.pageSize.getHeight();
	const usableWidth = pageWidth - left - right;

	// Font size and line height
	const fontSize = 8;
	doc.setFontSize(fontSize);
	const lineHeight = fontSize * 1; // adjust if needed

	// Split the markdown into lines (handles \n)
	const paragraphs = text.split('\n');

	let y = top;

	for (const paragraph of paragraphs) {
		// Wrap each paragraph to fit the width
		const lines = doc.splitTextToSize(paragraph, usableWidth);

		for (const line of lines) {
			// If the line would overflow the bottom, add a new page
			if (y + lineHeight > pageHeight - bottom) {
				doc.addPage();
				y = top;
			}
			doc.text(line, left, y);
			y += lineHeight * 0.5;
		}
		// Add empty line at paragraph breaks
		y += lineHeight * 0.1;
	}

	doc.save(filename);
};
