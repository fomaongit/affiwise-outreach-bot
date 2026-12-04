import React from 'react';

export default function Skeleton({ width = '100%', height = 14, className = '', style = {} }) {
  return (
    <span
      className={`skeleton ${className}`.trim()}
      style={{ display: 'inline-block', width, height, flexShrink: 0, ...style }}
      aria-hidden="true"
    />
  );
}

export function SkeletonRows({ columns, rows = 5 }) {
  return Array.from({ length: rows }, (_, rowIndex) => (
    <tr key={`skeleton-row-${rowIndex}`} aria-hidden="true">
      {Array.from({ length: columns }, (_, columnIndex) => (
        <td key={`skeleton-cell-${columnIndex}`}>
          <Skeleton width={columnIndex === 0 ? '72%' : '86%'} />
        </td>
      ))}
    </tr>
  ));
}
