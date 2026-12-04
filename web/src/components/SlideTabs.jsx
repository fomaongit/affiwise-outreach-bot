import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * SlideTabs — a tab/segment switch that MOVES a sliding indicator via
 * transform: translate(...) instead of toggling an "active" background class.
 * Works for horizontal (row) and vertical (column) layouts.
 */
export default function SlideTabs({
  items,
  value,
  onChange,
  className = '',
  itemClassName = '',
  indicatorClassName = '',
  renderItem,
}) {
  const wrapRef = useRef(null);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0, ready: false });

  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const el = wrap.querySelector('[data-active="true"]');
    if (!el) return;
    setBox({
      left: el.offsetLeft,
      top: el.offsetTop,
      width: el.offsetWidth,
      height: el.offsetHeight,
      ready: true,
    });
  }, []);

  // Re-measure whenever the selection or items change.
  useLayoutEffect(() => { measure(); }, [measure, value, items]);

  // Re-measure on resize so the indicator stays glued to its tab.
  useLayoutEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  return (
    <div className={className} ref={wrapRef}>
      <span
        className={indicatorClassName}
        style={{
          transform: `translate(${box.left}px, ${box.top}px)`,
          width: box.width,
          height: box.height,
          opacity: box.ready ? 1 : 0,
        }}
      />
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          data-active={item.key === value}
          className={`${itemClassName} ${item.key === value ? 'active' : ''}`.trim()}
          onClick={() => onChange(item.key)}
          aria-pressed={item.key === value}
          aria-label={item.label}
        >
          {renderItem ? renderItem(item) : <span>{item.label}</span>}
        </button>
      ))}
    </div>
  );
}
