import React from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SpringSegmentedBarProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T | null;
  onChange: (next: T) => void;
  ariaLabel: string;
}

export function SpringSegmentedBar<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: SpringSegmentedBarProps<T>) {
  const activeIndex = value ? options.findIndex((o) => o.value === value) : -1;
  const count = Math.max(1, options.length);
  const hasSelection = activeIndex >= 0;

  return (
    <div
      className="spring-bar"
      role="radiogroup"
      aria-label={ariaLabel}
      style={{ '--seg-count': count } as React.CSSProperties}
    >
      <div
        className={`spring-pill ${hasSelection ? '' : 'is-hidden'}`}
        aria-hidden="true"
        style={{
          width: `calc((100% - 8px) / ${count})`,
          transform: `translateX(${Math.max(0, activeIndex) * 100}%)`,
        }}
      />
      {options.map((opt) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            className={`spring-option ${isActive ? 'is-active' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
