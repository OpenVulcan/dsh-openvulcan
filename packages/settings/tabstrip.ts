// Generated from Vulcan Code by scripts/sync-vulcan.mjs. / 由 Vulcan Code 同步生成。
import { useLayoutEffect, type RefObject } from "react";

const ACTIVE_TAB_ROW_SELECTOR = '.vk-dir-row[aria-current="page"]';

// useTabStripOverflow makes a strip wider than its pane discoverable: edge flags drive a fade where tabs are hidden,
// a vertical wheel scrolls the strip sideways, and the active tab is scrolled into view when it changes.
// useTabStripOverflow 让宽于面板的标签条可被发现：边缘标记驱动被遮住一侧的渐隐，竖向滚轮横向滚动标签条，
// 当前标签变化时滚动到可见范围。
// Parameters: the scrolling strip and whether tabs mode is active. Returns nothing.
// 参数：可滚动标签条及是否处于标签模式。无返回值。
export function useTabStripOverflow(stripRef: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!enabled || !strip) return;
    let activeRow: Element | null = null;
    const update = () => {
      const row = strip.querySelector<HTMLElement>(ACTIVE_TAB_ROW_SELECTOR);
      if (row && row !== activeRow) {
        const stripRect = strip.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        if (rowRect.left < stripRect.left) strip.scrollLeft += rowRect.left - stripRect.left;
        else if (rowRect.right > stripRect.right) strip.scrollLeft += rowRect.right - stripRect.right;
      }
      activeRow = row;
      const overflowStart = strip.scrollLeft > 1;
      const overflowEnd = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      strip.toggleAttribute("data-overflow-start", overflowStart);
      strip.toggleAttribute("data-overflow-end", overflowEnd);
    };
    const wheel = (event: WheelEvent) => {
      if (strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    strip.addEventListener("wheel", wheel, { passive: false });
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resizeObserver?.observe(strip);
    const mutationObserver = new MutationObserver(update);
    mutationObserver.observe(strip, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current"] });
    return () => {
      strip.removeEventListener("scroll", update);
      strip.removeEventListener("wheel", wheel);
      resizeObserver?.disconnect();
      mutationObserver.disconnect();
    };
  }, [enabled, stripRef]);
}

// useSlidingTabIndicator keeps one shared underline aligned with the active tab so selection changes slide instead of jumping.
// useSlidingTabIndicator 让共享下划线对齐当前标签，使切换时滑动过去而不是跳变。
// Parameters: the scrolling navigation strip, the indicator element and whether tabs mode is active. Returns nothing.
// 参数：可滚动导航条、指示条元素及是否处于标签模式。无返回值。
export function useSlidingTabIndicator(
  navigationRef: RefObject<HTMLElement | null>,
  indicatorRef: RefObject<HTMLSpanElement | null>,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const navigation = navigationRef.current;
    const indicator = indicatorRef.current;
    if (!enabled || !navigation || !indicator) return;
    // observedRow tracks the row whose size changes (font loading, label updates) must re-align the indicator.
    // observedRow 记录其尺寸变化（字体加载、文案更新）需要重新对齐指示条的菜单行。
    let observedRow: Element | null = null;
    let frame = 0;
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => align());
    const align = () => {
      const row = navigation.querySelector(ACTIVE_TAB_ROW_SELECTOR);
      if (row !== observedRow) {
        if (observedRow) resizeObserver?.unobserve(observedRow);
        if (row) resizeObserver?.observe(row);
        observedRow = row;
      }
      if (!row) {
        indicator.dataset.visible = "false";
        return;
      }
      // Offsets include scrollLeft so the indicator stays attached to its tab inside the horizontally scrolling strip.
      // 偏移包含 scrollLeft，使指示条在横向滚动的标签条内始终贴合其标签。
      const navigationRect = navigation.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      indicator.style.setProperty("--tab-indicator-x", `${rowRect.left - navigationRect.left + navigation.scrollLeft}px`);
      indicator.style.setProperty("--tab-indicator-width", `${rowRect.width}px`);
      indicator.dataset.visible = "true";
    };
    align();
    // The first placement must not animate from the origin; motion starts only after the initial position is painted.
    // 首次定位不能从原点滑入；初始位置绘制完成后才启用动画。
    frame = requestAnimationFrame(() => { indicator.dataset.animate = "true"; });
    const mutationObserver = new MutationObserver(() => align());
    mutationObserver.observe(navigation, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "aria-current"] });
    resizeObserver?.observe(navigation);
    return () => {
      cancelAnimationFrame(frame);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      delete indicator.dataset.animate;
    };
  }, [enabled, indicatorRef, navigationRef]);
}
