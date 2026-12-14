'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useQueryClient } from '@tanstack/react-query';
import { CHATS_KEY } from '@/hooks/user/chats';
import type { StudioMode } from '../modes';
import { chatTitle, toStored } from './stored';
import type { Turn } from './types';

const SAVE_DELAY_MS = 500;
const RETRY_DELAYS_MS = [2_000, 8_000];

interface Save {
  id: string;
  body: string;
}

const put = ({ id, body }: Save) =>
  axios.put(`/api/me/chats/${id}`, body, {
    headers: { 'Content-Type': 'application/json' },
  });

/** Keeps the address bar on the open chat, so a refresh reopens it. */
const showInUrl = (id: string | null) => {
  const query = id ? `?chat=${id}` : '';
  window.history.replaceState(null, '', window.location.pathname + query);
};

/**
 * Saves the conversation as it changes. A chat gets its id, and its place in
 * the address bar, with its first change; opening one saves nothing.
 */
export const useSavedChat = (mode: StudioMode, turns: Turn[]) => {
  const queryClient = useQueryClient();
  const [chatId, setChatId] = useState<string | null>(null);
  const idRef = useRef<string | null>(null);
  // The turns as last opened or handed over for saving.
  const known = useRef('[]');
  const waiting = useRef<Save | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // One save at a time, so an older version can't land on a newer one.
  const queue = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const save = waiting.current;
    if (!save) return;
    waiting.current = null;
    queue.current = queue.current.then(async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await put(save);
          void queryClient.invalidateQueries({ queryKey: CHATS_KEY });
          return;
        } catch (err) {
          const status = axios.isAxiosError(err) ? err.response?.status : 0;
          const permanent = status && status < 500 && status !== 429;
          const delay = RETRY_DELAYS_MS[attempt];
          // A newer version is waiting: let it carry these changes instead.
          if (waiting.current?.id === save.id) return;
          if (permanent || delay === undefined) {
            toast.error(
              (axios.isAxiosError(err) && err.response?.data?.message) ||
                'This chat couldn’t be saved.',
              { id: 'chat-save' },
            );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    });
  }, [queryClient]);

  useEffect(() => {
    if (turns.length === 0) return;
    const stored = toStored(turns);
    const json = JSON.stringify(stored);
    if (json === known.current) return;
    known.current = json;
    if (!idRef.current) {
      idRef.current = crypto.randomUUID();
      setChatId(idRef.current);
      showInUrl(idRef.current);
    }
    waiting.current = {
      id: idRef.current,
      body: JSON.stringify({ mode, title: chatTitle(turns), turns: stored }),
    };
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  }, [turns, mode, flush]);

  // Leaving the studio, or the page, saves what is still waiting.
  useEffect(() => {
    const onHide = () => {
      const save = waiting.current;
      if (!save) return;
      waiting.current = null;
      clearTimeout(timer.current);
      void fetch(`/api/me/chats/${save.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: save.body,
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      flush();
    };
  }, [flush]);

  /** Switches to another chat, or to a new one with null. */
  const switchTo = useCallback(
    (id: string | null, opened: Turn[]) => {
      flush();
      idRef.current = id;
      known.current = JSON.stringify(toStored(opened));
      setChatId(id);
    },
    [flush],
  );

  return { chatId, switchTo, showInUrl };
};
