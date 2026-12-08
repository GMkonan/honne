import { type ComponentProps, type ReactNode, useRef } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { LibrarySectionNav } from "./LibrarySectionNav.tsx";
import "./PageUI.css";

type LibraryPageProps = ComponentProps<"main"> & {
  active: ComponentProps<typeof LibrarySectionNav>["active"];
};

export function LibraryPage(
  { active, children, className = "", tabIndex = -1, ...props }:
    LibraryPageProps,
) {
  return (
    <main
      {...props}
      className={`page-container content library-page ${className}`}
      tabIndex={tabIndex}
    >
      <LibrarySectionNav active={active} />
      {children}
    </main>
  );
}

interface PageHeadingProps {
  title: string;
  id?: string;
  level?: 1 | 2;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeading(
  { title, id, level = 2, eyebrow, description, actions, className = "" }:
    PageHeadingProps,
) {
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <header className={`ui-page-heading ${className}`}>
      <div className="ui-page-heading-copy">
        {eyebrow && <div className="ui-page-eyebrow">{eyebrow}</div>}
        <Heading className="ui-page-title" id={id}>{title}</Heading>
        {description && <p className="ui-page-description">{description}</p>}
      </div>
      {actions && <div className="ui-page-actions">{actions}</div>}
    </header>
  );
}

type ActionVariant = "primary" | "secondary" | "danger";

export function ActionButton(
  { variant = "secondary", className = "", type = "button", ...props }:
    & ComponentProps<"button">
    & { variant?: ActionVariant },
) {
  return (
    <button
      {...props}
      type={type}
      className={`ui-button ui-button--${variant} ${className}`}
    />
  );
}

export function ActionLink(
  { variant = "secondary", className = "", ...props }: ComponentProps<"a"> & {
    href: string;
    variant?: ActionVariant;
  },
) {
  return (
    <a {...props} className={`ui-button ui-button--${variant} ${className}`} />
  );
}

interface SearchFieldProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  type?: "text" | "search";
  className?: string;
}

export function SearchField(
  {
    label,
    placeholder,
    value,
    onChange,
    onClear,
    type = "search",
    className = "",
  }: SearchFieldProps,
) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`ui-search ${className}`}>
      <label>
        <Search size={18} aria-hidden="true" />
        <span className="sr-only">{label}</span>
        <input
          ref={input}
          type={type}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      {value && onClear && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onClear();
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

type SelectFieldProps = Omit<ComponentProps<"select">, "onChange"> & {
  label: string;
  hideLabel?: boolean;
  onChange: (value: string) => void;
};

export function SelectField(
  { label, hideLabel = false, onChange, className = "", ...props }:
    SelectFieldProps,
) {
  return (
    <label className={`ui-select ${className}`}>
      <span className={hideLabel ? "sr-only" : "ui-control-label"}>
        {label}
      </span>
      <span className="ui-select-control">
        <select {...props} onChange={(event) => onChange(event.target.value)} />
        <ChevronDown size={15} aria-hidden="true" />
      </span>
    </label>
  );
}
