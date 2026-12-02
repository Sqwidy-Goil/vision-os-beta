import type { ApplicationContext, ApplicationDefinition, ApplicationInstance } from '../types';
import { ellipsis, fillRoundedRect, roundedRect } from '../spatial/canvasUi';
import { drawInterfaceIcon } from '../spatial/interfaceIcons';
import { actionAt, drawButton, isTapEvent, registerCanvasAction, type CanvasAction } from './ui';

const ACCENT = '#9fc5ff';
const FONT = '-apple-system, BlinkMacSystemFont, sans-serif';
const CATEGORIES = ['All', 'Essentials', 'Media', 'Play'] as const;
type Category = typeof CATEGORIES[number];

const CATEGORY_IDS: Record<Exclude<Category, 'All'>, ReadonlySet<string>> = {
  Essentials: new Set(['notes', 'calculator', 'clock', 'browser', 'files']),
  Media: new Set(['photos', 'video', 'music', 'spotify', 'youtube', 'camera']),
  Play: new Set(['memory', 'echo', 'reflex']),
};

function inCategory(application: ApplicationDefinition, category: Category): boolean {
  return category === 'All' || CATEGORY_IDS[category].has(application.id);
}

function typeHint(application: ApplicationDefinition): string {
  if (application.id === 'browser' || application.id === 'youtube') return 'Web · VR limited';
  if (application.id === 'companion') return 'External sensor';
  return application.description || 'Local workspace';
}

function label(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  width: number,
  size: number,
  color: string,
  weight = 400,
  align: CanvasTextAlign = 'left',
): void {
  context.font = `${weight} ${size}px ${FONT}`;
  context.fillStyle = color;
  context.textAlign = align;
  context.textBaseline = 'middle';
  context.fillText(ellipsis(context, text, width), x, y, width);
}

export function createAppLibrary(context: ApplicationContext, getApplications: () => ApplicationDefinition[]): ApplicationInstance {
  let category: Category = 'All';
  let page = 0;
  let selectedId: string | undefined;
  let actions: CanvasAction[] = [];

  return {
    render(canvas, width, height) {
      actions = [];
      // Read the live registry, including applications registered after creation.
      const applications = getApplications().filter((application) => application.id !== 'app-library');
      const filtered = applications.filter((application) => inCategory(application, category));
      const columns = width < 760 ? 2 : 4;
      const pageSize = columns * 2;
      const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
      page = Math.max(0, Math.min(page, pageCount - 1));

      const compact = height < 380;
      const narrow = width < 600;
      const stackedFooter = width < 760;
      const padding = narrow || compact ? 12 : 28;
      const gap = compact ? 8 : narrow ? 10 : 16;
      const contentWidth = width - padding * 2;
      const tabsY = padding + (compact ? 34 : 68);
      const tabsHeight = compact ? 30 : 44;
      const gridY = tabsY + tabsHeight + (compact ? 10 : 20);
      const footerHeight = stackedFooter ? (compact ? 50 : 70) : (compact ? 34 : 46);
      const footerY = height - padding - footerHeight;
      const gridBottom = footerY - (compact ? 10 : 20);
      const cardWidth = (contentWidth - gap * (columns - 1)) / columns;
      const cardHeight = (gridBottom - gridY - gap) / 2;

      canvas.save();
      canvas.beginPath();
      canvas.rect(0, 0, width, height);
      canvas.clip();
      fillRoundedRect(canvas, 0, 0, width, height, 24, '#14181f');

      const countWidth = Math.min(130, contentWidth * 0.3);
      label(canvas, 'App Library', padding, padding + 15, contentWidth - countWidth - 12, narrow ? 22 : 28, '#f3f6fc', 650);
      label(canvas, `${applications.length} ${applications.length === 1 ? 'app' : 'apps'}`, width - padding, padding + 15, countWidth, narrow ? 14 : 18, '#a4b0c2', 500, 'right');
      if (!compact) label(canvas, 'Your spatial workspace', padding, padding + 47, contentWidth, narrow ? 14 : 17, '#8d9aac');

      const tabsWidth = Math.min(contentWidth, 720);
      const tabGap = narrow ? 6 : 10;
      const tabUnit = (tabsWidth - tabGap * 3) / 4.65;
      const tabWeights = [1, 1.55, 1.1, 1];
      let tabX = padding;
      CATEGORIES.forEach((name, index) => {
        const tabWidth = tabUnit * tabWeights[index];
        const count = applications.filter((application) => inCategory(application, name)).length;
        const tabLabel = width < 760 ? name : `${name}  ${count}`;
        const control = drawButton(canvas, tabX, tabsY, tabWidth, tabsHeight, tabLabel, () => {
          if (category === name) return;
          category = name;
          page = 0;
          context.window.requestRender();
        }, category === name, ACCENT);
        // Keep the complete category count available even on narrow canvases.
        control.label = `${name}, ${count} ${count === 1 ? 'app' : 'apps'}`;
        actions.push(control);
        tabX += tabWidth + tabGap;
      });

      if (filtered.length === 0) {
        const centerY = (gridY + gridBottom) / 2;
        label(canvas, 'No apps in this category', width / 2, centerY - 11, contentWidth, compact ? 16 : 22, '#dce5f3', 600, 'center');
        label(canvas, 'Select another category to explore.', width / 2, centerY + 16, contentWidth, compact ? 12 : 15, '#8d9aac', 400, 'center');
      }

      filtered.slice(page * pageSize, (page + 1) * pageSize).forEach((application, index) => {
        const x = padding + (index % columns) * (cardWidth + gap);
        const y = gridY + Math.floor(index / columns) * (cardHeight + gap);
        const selected = selectedId === application.id;
        fillRoundedRect(canvas, x, y, cardWidth, cardHeight, compact ? 12 : 18, selected ? '#29384d' : '#222832');
        roundedRect(canvas, x + 0.5, y + 0.5, cardWidth - 1, cardHeight - 1, compact ? 12 : 18);
        canvas.lineWidth = 1;
        canvas.strokeStyle = selected ? ACCENT : 'rgba(224,233,250,0.10)';
        canvas.stroke();

        const horizontal = cardHeight < 128;
        const dense = cardHeight < 64;
        const inset = horizontal ? 10 : 16;
        const badgeSize = horizontal ? (dense ? 28 : 40) : (narrow ? 44 : 48);
        const badgeX = x + inset;
        const badgeY = horizontal ? y + (cardHeight - badgeSize) / 2 : y + inset;
        fillRoundedRect(canvas, badgeX, badgeY, badgeSize, badgeSize, dense ? 9 : 14, application.color);
        const iconSize = badgeSize * 0.56;
        const iconInset = (badgeSize - iconSize) / 2;
        drawInterfaceIcon(canvas, application.id, badgeX + iconInset, badgeY + iconInset, iconSize, '#182231');

        const textX = horizontal ? badgeX + badgeSize + 10 : x + inset;
        const textWidth = x + cardWidth - inset - textX;
        const titleY = horizontal ? y + cardHeight / 2 - (dense ? 8 : 12) : y + cardHeight - 46;
        const hintY = horizontal ? y + cardHeight / 2 + (dense ? 10 : 14) : y + cardHeight - 21;
        label(canvas, application.name, textX, titleY, textWidth, dense ? 14 : narrow ? 17 : 20, '#f0f4fa', 600);
        label(canvas, typeHint(application), textX, hintY, textWidth, dense ? 11 : narrow ? 12 : 15, '#a3afc0');

        const control: CanvasAction = {
          x, y, width: cardWidth, height: cardHeight,
          enabled: true,
          label: `Open ${application.name}`,
          action: () => {
            selectedId = application.id;
            context.openApp(application.id);
            context.window.requestRender();
          },
        };
        actions.push(control);
        registerCanvasAction(canvas, control);
      });

      const buttonWidth = narrow ? 76 : 104;
      const buttonHeight = compact ? 28 : 40;
      const nextX = width - padding - buttonWidth;
      const previousX = stackedFooter ? padding : nextX - buttonWidth - 140;
      const pageLeft = previousX + buttonWidth;
      const pageRight = nextX;
      const changePage = (delta: number): void => {
        const nextPage = Math.max(0, Math.min(pageCount - 1, page + delta));
        if (nextPage === page) return;
        page = nextPage;
        context.window.requestRender();
      };
      actions.push(drawButton(canvas, previousX, footerY, buttonWidth, buttonHeight, 'Previous', () => changePage(-1), false, ACCENT, page > 0));
      actions.push(drawButton(canvas, nextX, footerY, buttonWidth, buttonHeight, 'Next', () => changePage(1), false, ACCENT, page < pageCount - 1));
      label(canvas, `Page ${page + 1} of ${pageCount}`, (pageLeft + pageRight) / 2, footerY + buttonHeight / 2, pageRight - pageLeft - 12, compact ? 12 : 16, '#c3cddd', 500, 'center');
      const instruction = context.isVrActive() ? 'Point and pinch to open' : 'Select an app to open';
      label(canvas, instruction,
        stackedFooter ? width / 2 : padding,
        stackedFooter ? footerY + buttonHeight + 14 : footerY + buttonHeight / 2,
        stackedFooter ? contentWidth : previousX - padding - 20,
        compact ? 12 : 16, '#8d9aac', 400, stackedFooter ? 'center' : 'left');
      canvas.restore();
    },
    pointer(x, y, event) {
      return isTapEvent(event) && actionAt(actions, x, y);
    },
  };
}
