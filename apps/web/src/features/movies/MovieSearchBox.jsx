import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { Button } from '../../components/ui/button.jsx';
import { DEFAULT_SUGGESTIONS_LIMIT, fetchMovieSuggestions, movieQueryKeys } from './movies.api.js';

export function MovieSearchBox({
  value = '',
  onSubmitSearch,
  onSelectSuggestion,
  limit = DEFAULT_SUGGESTIONS_LIMIT,
  debounceMs = 250,
  suggestionOnly = false,
}) {
  const inputId = useId();
  const listboxId = useId();
  const containerRef = useRef(null);
  const [inputValue, setInputValue] = useState(value);
  const [debouncedQuery, setDebouncedQuery] = useState(value.trim());
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    setInputValue(value);
    setDebouncedQuery(value.trim());
  }, [value]);

  useEffect(() => {
    const trimmed = inputValue.trim();
    if (debounceMs <= 0) {
      setDebouncedQuery(trimmed);
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), debounceMs);
    return () => clearTimeout(timer);
  }, [inputValue, debounceMs]);

  useEffect(() => {
    function handleOutsideClick(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const canSuggest = debouncedQuery.length >= 2 && debouncedQuery.length <= 100;
  const suggestionsQuery = useQuery({
    queryKey: movieQueryKeys.suggestions(debouncedQuery, limit),
    queryFn: () => fetchMovieSuggestions({ q: debouncedQuery, limit }),
    enabled: canSuggest && isOpen,
    staleTime: 30_000,
  });

  const suggestions = suggestionsQuery.data?.data ?? [];
  const showDropdown = isOpen && canSuggest;

  function handleFormSubmit(event) {
    event.preventDefault();
    if (suggestionOnly && inputValue.trim()) {
      if (debouncedQuery === inputValue.trim() && suggestions[0]) handleSelect(suggestions[0]);
      return;
    }
    setIsOpen(false);
    setActiveIndex(-1);
    onSubmitSearch?.(inputValue.trim());
  }

  function handleSelect(movie) {
    setIsOpen(false);
    setActiveIndex(-1);
    setInputValue(movie.title);
    onSelectSuggestion?.(movie);
  }

  function handleClear() {
    setInputValue('');
    setDebouncedQuery('');
    setIsOpen(false);
    setActiveIndex(-1);
    onSubmitSearch?.('');
  }

  function handleKeyDown(event) {
    if (!showDropdown || suggestions.length === 0) {
      if (event.key === 'Escape') {
        setIsOpen(false);
        setActiveIndex(-1);
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0 && suggestions[activeIndex]) {
      event.preventDefault();
      handleSelect(suggestions[activeIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setIsOpen(false);
      setActiveIndex(-1);
    }
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <form onSubmit={handleFormSubmit} role="search" className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-foreground">
            Tìm kiếm phim
          </label>
          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground"
            />
            <input
              id={inputId}
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showDropdown}
              aria-controls={listboxId}
              aria-activedescendant={
                activeIndex >= 0 && suggestions[activeIndex]
                  ? `${listboxId}-opt-${suggestions[activeIndex].id}`
                  : undefined
              }
              maxLength={100}
              value={inputValue}
              onChange={(event) => {
                setInputValue(event.target.value);
                setIsOpen(true);
                setActiveIndex(-1);
              }}
              onFocus={() => {
                if (inputValue.trim().length >= 2) setIsOpen(true);
              }}
              onBlur={(event) => {
                // Close dropdown cleanly when Tab/Shift+Tab moves focus outside the search widget.
                if (containerRef.current && !containerRef.current.contains(event.relatedTarget)) {
                  setIsOpen(false);
                  setActiveIndex(-1);
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder="Nhập tên phim (tối thiểu 2 ký tự để gợi ý)…"
              className="min-h-11 w-full rounded-control border border-border-interactive bg-surface py-2 pl-9 pr-12 text-sm text-foreground placeholder:text-muted-foreground"
            />
            {inputValue && (
              <button
                type="button"
                aria-label="Xóa từ khóa tìm kiếm"
                onClick={handleClear}
                className="absolute right-0 inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-control text-muted-foreground hover:bg-surface-hover hover:text-foreground"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <div className="flex items-end">
          <Button type="submit" className="min-h-11 w-full sm:w-auto">
            Tìm phim
          </Button>
        </div>
      </form>

      {showDropdown && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Gợi ý phim"
          className="absolute z-20 mt-1 w-full overflow-hidden rounded-control border border-border bg-surface shadow-[var(--elevation-overlay)]"
        >
          {suggestionsQuery.isPending && (
            <p aria-live="polite" className="px-4 py-3 text-sm text-muted-foreground">
              Đang tìm gợi ý phim…
            </p>
          )}
          {suggestionsQuery.isError && (
            <p role="status" className="px-4 py-3 text-sm text-destructive">
              Không thể tải gợi ý phim lúc này.
            </p>
          )}
          {!suggestionsQuery.isPending && !suggestionsQuery.isError && suggestions.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">Không tìm thấy gợi ý phù hợp.</p>
          )}
          {!suggestionsQuery.isPending &&
            !suggestionsQuery.isError &&
            suggestions.map((movie, index) => {
              const isSelected = index === activeIndex;
              return (
                <div
                  key={movie.id}
                  id={`${listboxId}-opt-${movie.id}`}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(event) => {
                    // Preserve combobox focus so click/tap activates reliably on mouse and touch.
                    event.preventDefault();
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleSelect(movie)}
                  className={`flex min-h-11 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left text-sm transition-colors ${
                    isSelected
                      ? 'bg-surface-active font-semibold text-foreground'
                      : 'text-foreground hover:bg-surface-hover'
                  }`}
                >
                  {movie.posterUrl ? (
                    <img
                      src={movie.posterUrl}
                      alt=""
                      width={28}
                      height={42}
                      loading="lazy"
                      className="h-10 w-7 shrink-0 rounded-small object-cover"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="inline-flex h-10 w-7 shrink-0 items-center justify-center rounded-small border border-border bg-background text-xs font-semibold text-muted-foreground"
                    >
                      {movie.title.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="truncate">{movie.title}</span>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}
