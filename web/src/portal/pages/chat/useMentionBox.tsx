import {
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import type { PortalMentionCandidate } from '@api/portal';
import { useMentions } from '@portal/api/chat';
import { serializeMentions } from '@portal/lib/chatModel';
import { applyMention, keepClosed, mentionQuery } from '@portal/lib/chatView';
import MentionPicker, { optionId, useSettled } from './MentionPicker';

export type ChosenMentions = { label: string; token: string }[];

/**
 * A box of text with the `@` of the portal: the people of the place (a channel, a post, or a forum for a new post) that
 * match, the one chosen with the keys, the token kept for each name chosen. `enabled` false: no picker.
 */
export function useMentionBox(
  placeId: string,
  enabled: boolean,
  initial = '',
  initialChosen: ChosenMentions = [],
) {
  const [text, setText] = useState(initial);
  const [chosen, setChosen] = useState<ChosenMentions>(initialChosen);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // The `@` the person closed with Escape stays closed until they type another one.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const listId = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const mention = mentionQuery(text, caret);
  const pickerOpen = mention !== null && mention.start !== closedAt && enabled;
  const settled = useSettled(mention?.query ?? '');
  const found = useMentions(placeId, settled, pickerOpen);
  const people = pickerOpen ? (found.data ?? []) : [];
  const current = Math.min(active, Math.max(people.length - 1, 0));
  const content = useMemo(() => serializeMentions(text.trim(), chosen), [text, chosen]);

  function pick(person: PortalMentionCandidate) {
    if (!mention) return;
    setActive(0);
    const next = applyMention(text, mention.start, caret, person.name);
    setText(next.text);
    setCaret(next.caret);
    setChosen((all) => [...all, { label: person.name, token: person.token }]);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  /**
   * The keys of the picker first (arrows; Enter or Tab to choose; Escape to close) and an IME choosing a character:
   * true when the key was theirs, and the box does nothing else with it.
   */
  function onPickerKey(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (e.nativeEvent.isComposing) return true;
    if (pickerOpen && people.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActive((current + step + people.length) % people.length);
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(people[current]!);
        return true;
      }
    }
    if (pickerOpen && e.key === 'Escape') {
      e.preventDefault();
      setClosedAt(mention?.start ?? null);
      return true;
    }
    return false;
  }

  /** What the textarea needs for the picker (a combobox) and for its text. */
  const areaProps = {
    ref: area,
    value: text,
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-expanded': pickerOpen,
    'aria-controls': pickerOpen ? listId : undefined,
    'aria-activedescendant': pickerOpen && people.length > 0 ? optionId(listId, current) : undefined,
    onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
      const value = e.target.value;
      const at = e.target.selectionStart;
      setText(value);
      setCaret(at);
      setActive(0);
      // The `@` closed with Escape stays closed while the same mention goes on.
      setClosedAt((closed) => keepClosed(closed, value, at));
    },
    onSelect: (e: SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart),
  };

  const picker = pickerOpen ? (
    <MentionPicker
      id={listId}
      people={people}
      loading={found.isPending}
      active={current}
      onActive={setActive}
      onPick={pick}
    />
  ) : null;

  /** A text and its chosen people in the box (an edit, a draft back), or an empty box (after a send). */
  function load(next: { text: string; chosen: ChosenMentions }) {
    setText(next.text);
    setChosen(next.chosen);
    setCaret(0);
  }

  return { text, chosen, content, area, areaProps, picker, onPickerKey, load };
}
