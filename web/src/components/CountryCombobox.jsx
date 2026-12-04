import React, { useEffect, useMemo, useRef, useState } from 'react';
import { countryName, countryFlag } from '../utils/countries.js';

const money = (value) => `$${Number(value || 0).toFixed(2)}`;

/**
 * CountryCombobox
 * A searchable country picker with a custom dropdown (not a native <datalist>),
 * so the dropdown is exactly as wide as the input and each option can render
 * rich content: flag + name on top, then price / availability below.
 *
 * Props:
 *   value        — current country code (upper-case)
 *   options      — array of { code, available, price }
 *   onChange     — (code) => void
 */
export default function CountryCombobox({ value = '', options = [], onChange }) {
  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [activeIndex, setActiveIndex] = useState(0);
  const [sort, setSort] = useState('available'); // 'available' | 'cheapest'

  useEffect(() => { setQuery(value); }, [value]);

  const filtered = useMemo(() => {
    const q = String(query || '').trim().toLowerCase();
    let items = options
      .map((opt) => ({ ...opt, name: countryName(opt.code) }))
      .sort((a, b) => {
        if (sort === 'cheapest') {
          // Cheapest first; keep zero-price / unknown entries at the bottom.
          const pa = Number(a.price) || 0;
          const pb = Number(b.price) || 0;
          if (pa === 0 && pb !== 0) return 1;
          if (pb === 0 && pa !== 0) return -1;
          return pa - pb;
        }
        return b.available - a.available;
      });
    if (q) {
      items = items.filter((opt) =>
        opt.code.toLowerCase().includes(q) || opt.name.toLowerCase().includes(q)
      );
    }
    return items;
  }, [options, query, sort]);

  useEffect(() => { setActiveIndex(0); }, [query, open, sort]);

  // Close when clicking outside.
  useEffect(() => {
    if (!open) return undefined;
    function onDocClick(event) {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  // Scroll active option into view while navigating with the keyboard.
  // children[0] is the sticky sort header, so options start at index 1.
  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.children[activeIndex + 1];
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  function select(code) {
    onChange(code);
    setQuery(code);
    setOpen(false);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const match = filtered[activeIndex] || filtered[0];
      if (match) select(match.code);
    } else if (event.key === 'Escape') {
      setOpen(false);
      setQuery(value);
    }
  }

  return (
    <div className="country-combobox" ref={wrapRef}>
      <input
        ref={inputRef}
        className="country-input"
        type="text"
        autoComplete="off"
        spellCheck={false}
        placeholder="Search country (e.g. US)"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          onChange(event.target.value.toUpperCase());
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="country-caret"
        aria-label="Toggle country list"
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
      </button>

      {open && (
        <div className="country-dropdown" ref={listRef}>
          <div className="country-sort">
            <span className="country-sort-label">Sort</span>
            <button
              type="button"
              className={`country-sort-btn ${sort === 'available' ? 'active' : ''}`}
              onClick={() => setSort('available')}
            >
              Availability
            </button>
            <button
              type="button"
              className={`country-sort-btn ${sort === 'cheapest' ? 'active' : ''}`}
              onClick={() => setSort('cheapest')}
            >
              Cheapest
            </button>
          </div>
          {filtered.length === 0 && (
            <div className="country-empty">No matching country</div>
          )}
          {filtered.map((opt, index) => (
            <button
              key={opt.code}
              type="button"
              className={`country-option ${index === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => { event.preventDefault(); select(opt.code); }}
            >
              <div className="country-option-top">
                <img className="country-flag" src={countryFlag(opt.code)} alt="" loading="lazy" />
                <span className="country-option-name">{opt.name}</span>
              </div>
              <div className="country-option-meta">
                {opt.available} available @ {money(opt.price)}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
