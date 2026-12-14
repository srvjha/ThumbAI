'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/user/auth';
import { waitForGeneration } from '@/hooks/user/generations';
import { uploadFile } from '@/config/falClient';
import {
  DEFAULT_TIER,
  EDIT_MODEL,
  PHOTO_MODEL,
  creditsPerImageFor,
  isAspectRatio,
  textModelFor,
} from '@/config/models';
import type { AspectRatio } from '@/config/models';
import type { PlanLevel } from '@/config/plans';
import type { ImageData } from '@/components/shared/imageUtils';
import type { GenerationItem } from '@/components/dashboard/types';
import { composePrompt, composeVideoPrompt } from '../presets';
import { MAX_VIDEO_NOTE_CHARS, findYoutubeLink } from '@/utils/youtube';
import type { VideoBrief, VideoIdea } from '@/types/video';
import { modeById, type StudioMode } from '../modes';
import { fromStored } from './stored';
import { useSavedChat } from './useSavedChat';
import type {
  Attachment,
  ChatSettings,
  GenerationRequest,
  StyleAnswers,
  Turn,
  VideoTurn,
} from './types';

const uid = () => crypto.randomUUID();

export const DEFAULT_SETTINGS: ChatSettings = {
  aspectRatios: ['16:9'],
  tier: DEFAULT_TIER,
  numImages: 1,
  outputFormat: 'jpeg',
  fourK: false,
  overlayText: '',
  stylePreset: '',
  guided: false,
};

const modelFor = (
  request: Omit<GenerationRequest, 'text'>,
  level: PlanLevel,
) =>
  request.target
    ? EDIT_MODEL
    : request.attachments.length > 0
      ? PHOTO_MODEL
      : textModelFor(request.settings.tier, level);

/** Credits a request will take, mirroring what the API charges. */
export const costOf = (
  request: Omit<GenerationRequest, 'text'>,
  level: PlanLevel,
) => {
  const perImage = creditsPerImageFor(modelFor(request, level), level);
  if (request.target) return perImage;
  return (
    perImage *
    request.settings.numImages *
    Math.max(request.settings.aspectRatios.length, 1)
  );
};

const isUrl = (text: string) => {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

/** Why this message can't be sent yet, or null when it can. */
export const sendBlocker = (
  mode: StudioMode,
  text: string,
  attachments: Attachment[],
  target: ImageData | null,
): string | null => {
  const trimmed = text.trim();
  if (findYoutubeLink(trimmed)) {
    return mode === 'blog'
      ? 'That’s a video link. Paste it in the Text tab.'
      : null;
  }
  if (target) return trimmed ? null : 'Describe the change you want.';
  if (mode === 'blog') {
    return isUrl(trimmed) ? null : 'Paste the full URL of a blog post.';
  }
  if (mode === 'image' && attachments.length === 0) {
    return 'Attach at least one image to work from.';
  }
  return trimmed.length >= 3 ? null : 'Describe the video in a few words.';
};

/**
 * "Make a 9:16 vertical version for Shorts" changes an edit's shape; any
 * other edit keeps the shape of the image it edits.
 */
const reshapeTo = (text: string, from: string): AspectRatio | null => {
  if (
    from !== '9:16' &&
    /\b9:16\b|\bvertical\b|\bfor (youtube )?shorts\b|\bshorts (cover|version|thumbnail)\b/i.test(
      text,
    )
  ) {
    return '9:16';
  }
  if (
    from !== '16:9' &&
    /\b16:9\b|\bhorizontal\b|\blandscape\b|\bwidescreen\b/i.test(text)
  ) {
    return '16:9';
  }
  return null;
};

const EDIT_SUGGESTIONS = [
  'Make the headline bigger and bolder',
  'Give the background more contrast so the subject pops',
  'Try a warmer, brighter colour palette',
];

/** One upload per photo, however many requests and chats use it. */
const uploads = new WeakMap<Attachment, Promise<string>>();

const uploadAttachment = (a: Attachment): Promise<string> => {
  if (a.url) return Promise.resolve(a.url);
  const running =
    uploads.get(a) ??
    uploadFile(a.file as File).then(
      (url) => {
        a.url = url;
        return url;
      },
      (err) => {
        // Forgotten, so that the next request tries again.
        uploads.delete(a);
        throw err;
      },
    );
  uploads.set(a, running);
  return running;
};

const uploadAttachments = (attachments: Attachment[]) =>
  Promise.all(attachments.map(uploadAttachment));

/** How long a generation may take to show up after its turn started. */
const APPEAR_TIMEOUT_MS = 90_000;

/**
 * The generations a turn asked for, found by the turn's id. A request that
 * was cut off by a reload still runs on the server and turns up here.
 */
const findGenerations = async (
  turn: Extract<Turn, { role: 'generation' }>,
  signal: AbortSignal,
): Promise<GenerationItem[]> => {
  for (;;) {
    const res = await axios.get('/api/me/generations', {
      params: { turn: turn.id },
    });
    const items: GenerationItem[] = res.data.data.items;
    const waited = Date.now() - turn.startedAt;
    if (
      signal.aborted ||
      items.length >= turn.ratios.length ||
      waited > APPEAR_TIMEOUT_MS
    ) {
      return items;
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
};

const isAbort = (err: unknown) =>
  err instanceof DOMException && err.name === 'AbortError';

const cancelJob = (generationId: string) =>
  axios
    .post(`/api/me/generations/${generationId}/cancel`, null, {
      validateStatus: (status) => status < 500,
    })
    .then((res) => res.status)
    .catch(() => 0);

const errorMessage = (err: unknown) =>
  axios.isAxiosError(err)
    ? (err.response?.data?.message ?? err.message)
    : err instanceof Error
      ? err.message
      : 'Something went wrong.';

/**
 * The studio's conversation: user turns, the style questions, and image
 * turns that write a prompt, render, and land in the thread. A follow-up
 * edits an image already in the thread, so it stays in context.
 */
export const useStudioChat = (mode: StudioMode) => {
  const queryClient = useQueryClient();
  const { data: account, refetch: refetchAccount } = useAuth();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_SETTINGS);
  // Explicit pick from an image's Edit; otherwise follow-ups use the latest.
  const [pickedTarget, setPickedTarget] = useState<ImageData | null>(null);
  const [followLatest, setFollowLatest] = useState(true);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const { chatId, switchTo, showInUrl } = useSavedChat(mode, turns);
  // In-flight runs by turn id, so Cancel can stop the wait and the jobs.
  const jobs = useRef(
    new Map<string, { controller: AbortController; ids: string[] }>(),
  );

  const level = account?.level ?? 'free';
  const workflow = modeById(mode).workflow;

  const latestImage = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (turn.role === 'generation' && turn.images.length > 0) {
        return turn.images[0];
      }
    }
    return null;
  }, [turns]);

  const target = pickedTarget ?? (followLatest ? latestImage : null);

  // A ready-made next step for the composer, after a finished image.
  const suggestion = useMemo(() => {
    const last = turns[turns.length - 1];
    if (!target || last?.role !== 'generation' || last.phase !== 'done') {
      return null;
    }
    const shapes = new Set(
      turns.flatMap((t) =>
        t.role === 'generation' ? t.images.map((i) => i.aspectRatio) : [],
      ),
    );
    if (
      mode !== 'blog' &&
      target.aspectRatio === '16:9' &&
      !shapes.has('9:16')
    ) {
      return 'Make a 9:16 vertical version of this thumbnail for Shorts';
    }
    if (target.aspectRatio === '9:16' && !shapes.has('16:9')) {
      return 'Make a 16:9 YouTube thumbnail version of this';
    }
    const done = turns.filter(
      (t) => t.role === 'generation' && t.phase === 'done',
    ).length;
    return EDIT_SUGGESTIONS[(done - 1) % EDIT_SUGGESTIONS.length];
  }, [turns, target, mode]);

  const busy = turns.some(
    (t) =>
      (t.role === 'generation' &&
        (t.phase === 'writing' || t.phase === 'rendering')) ||
      (t.role === 'questions' && t.state === 'asking') ||
      (t.role === 'video' && (t.state === 'reading' || t.state === 'choosing')),
  );

  const patch = useCallback(
    (id: string, next: Partial<Extract<Turn, { role: 'generation' }>>) =>
      setTurns((prev) =>
        prev.map((t) =>
          t.id === id && t.role === 'generation' ? { ...t, ...next } : t,
        ),
      ),
    [],
  );

  /**
   * Uploads photos as soon as they are sent, so the saved chat has them. A
   * failure is left for the run to report: it tries again.
   */
  const uploadEarly = useCallback((attachments: Attachment[]) => {
    if (attachments.every((a) => a.url)) return;
    uploadAttachments(attachments)
      // The URL lands on the attachment itself; a new array triggers a save.
      .then(() => setTurns((prev) => [...prev]))
      .catch(() => {});
  }, []);

  const submitOne = async (
    request: GenerationRequest,
    aspectRatio: string,
    referenceUrls: string[],
    turnId: string,
  ) => {
    const { settings: s, answers, target: edit, text } = request;
    const style = answers
      ? { choices: 'form', userChoices: answers }
      : { choices: 'random', userChoices: '' };

    if (edit) {
      return axios.post('/api/edit', {
        turnId,
        mode: 'chat',
        prompt: text,
        numImages: 1,
        outputFormat: s.outputFormat,
        fourK: s.fourK,
        images_urls: [edit.url, ...referenceUrls],
        aspectRatio,
        workflow,
      });
    }
    if (referenceUrls.length > 0) {
      return axios.post('/api/edit', {
        turnId,
        mode: 'normal',
        prompt: composePrompt(text, s.overlayText, s.stylePreset),
        numImages: s.numImages,
        outputFormat: s.outputFormat,
        fourK: s.fourK,
        images_urls: referenceUrls,
        aspectRatio,
        workflow: 'IMAGE_TO_IMAGE',
        ...style,
      });
    }
    if (mode === 'blog') {
      return axios.post('/api/generate', {
        turnId,
        blogUrl: text.trim(),
        numImages: s.numImages,
        outputFormat: s.outputFormat,
        fourK: s.fourK,
        aspectRatio,
        workflow: 'URL_TO_IMAGE',
        tier: s.tier,
        ...style,
      });
    }
    return axios.post('/api/generate', {
      turnId,
      prompt: composePrompt(text, s.overlayText, s.stylePreset),
      numImages: s.numImages,
      outputFormat: s.outputFormat,
      fourK: s.fourK,
      aspectRatio,
      workflow: 'TEXT_TO_IMAGE',
      tier: s.tier,
      ...style,
    });
  };

  const run = useCallback(
    async (request: GenerationRequest) => {
      const cost = costOf(request, level);
      if (account?.credits !== undefined && account.credits < cost) {
        toast.error(
          `This needs ${cost} credits and you have ${account.credits}.`,
        );
        return;
      }

      const ratios = request.target
        ? [
            reshapeTo(request.text, request.target.aspectRatio) ??
              request.target.aspectRatio,
          ]
        : request.settings.aspectRatios;
      const id = uid();
      const startedAt = Date.now();
      const job = { controller: new AbortController(), ids: [] as string[] };
      const { signal } = job.controller;
      jobs.current.set(id, job);
      setTurns((prev) => [
        ...prev,
        {
          id,
          role: 'generation',
          phase: 'writing',
          request,
          ratios,
          images: [],
          startedAt,
          // The server's answer replaces this once it has one.
          modelName: modelFor(request, level).modelName,
          generationIds: [],
        },
      ]);

      try {
        const referenceUrls = await uploadAttachments(request.attachments);
        // Each format is its own job; run them side by side.
        const perRatio = await Promise.all(
          ratios.map(async (aspectRatio) => {
            const res = await submitOne(
              request,
              aspectRatio,
              referenceUrls,
              id,
            );
            const data = res.data.data;
            if (!data.valid_prompt) {
              throw new Error(data.response ?? 'Invalid prompt');
            }
            const generationId: string = data.generationId;
            job.ids.push(generationId);
            // Cancelled while the prompt was being written: the job exists
            // now, so stop it too.
            if (signal.aborted) {
              void cancelJob(generationId);
              throw new DOMException('Aborted', 'AbortError');
            }
            setTurns((prev) =>
              prev.map((t) =>
                t.id === id && t.role === 'generation'
                  ? {
                      ...t,
                      phase: 'rendering',
                      generationIds: [...(t.generationIds ?? []), generationId],
                      // The first format to come back speaks for the turn.
                      writingMs: t.writingMs ?? Date.now() - startedAt,
                      reply: t.reply ?? data.reply ?? null,
                      archetype: t.archetype ?? data.archetype ?? null,
                      headline: t.headline ?? data.headline ?? null,
                      modelName: data.modelName ?? t.modelName,
                    }
                  : t,
              ),
            );
            const urls = await waitForGeneration(queryClient, generationId, {
              signal,
            });
            return urls.map((url) => ({ url, aspectRatio }));
          }),
        );
        if (signal.aborted) return;
        const images = perRatio.flat();
        if (images.length === 0) throw new Error('No images came back.');
        patch(id, { phase: 'done', images, finishedAt: Date.now() });
        // A fresh result becomes the default thing follow-ups edit, unless
        // another chat was opened in the meantime.
        if (turnsRef.current.some((t) => t.id === id)) {
          setPickedTarget(null);
          setFollowLatest(true);
        }
      } catch (err) {
        // cancel() has already marked the turn.
        if (signal.aborted || isAbort(err)) return;
        patch(id, {
          phase: 'failed',
          error: errorMessage(err),
          finishedAt: Date.now(),
        });
      } finally {
        jobs.current.delete(id);
        // Failed jobs are refunded server side; resync either way.
        refetchAccount();
        queryClient.invalidateQueries({ queryKey: ['me', 'generations'] });
      }
    },
    // submitOne only reads its arguments and mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      account?.credits,
      level,
      patch,
      refetchAccount,
      queryClient,
      mode,
      workflow,
    ],
  );

  const patchVideo = useCallback(
    (id: string, next: Partial<VideoTurn>) =>
      setTurns((prev) =>
        prev.map((t) =>
          // A dismissed video stays dismissed when its reading lands late.
          t.id === id && t.role === 'video' && t.state !== 'dismissed'
            ? { ...t, ...next }
            : t,
        ),
      ),
    [],
  );

  /** Reads a video, or the script the user pasted for it. */
  const readVideo = useCallback(
    async (turn: VideoTurn, script?: string) => {
      patchVideo(turn.id, { state: 'reading' });
      try {
        const res = await axios.post<{ data: VideoBrief }>('/api/video', {
          url: turn.url,
          note: turn.note || undefined,
          script,
        });
        patchVideo(turn.id, { state: 'choosing', brief: res.data.data });
      } catch (err) {
        patchVideo(turn.id, {
          state: 'choosing',
          brief: {
            title: '',
            channel: '',
            frames: [],
            ...turn.brief,
            summary: '',
            ideas: [],
            problem: errorMessage(err),
          },
        });
      }
    },
    [patchVideo],
  );

  const send = useCallback(
    (
      text: string,
      attachments: Attachment[],
      options: { target?: ImageData | null } = {},
    ) => {
      const link = options.target ? null : findYoutubeLink(text);
      if (link) {
        if (account?.credits !== undefined && account.credits < 1) {
          toast.error('You need at least 1 credit to make a thumbnail.');
          return;
        }
        const turn: VideoTurn = {
          id: uid(),
          role: 'video',
          state: 'reading',
          url: `https://www.youtube.com/watch?v=${link.id}`,
          note: link.note.slice(0, MAX_VIDEO_NOTE_CHARS),
          attachments,
          settings,
        };
        setTurns((prev) => [
          ...prev,
          { id: uid(), role: 'user', text: text.trim(), attachments },
          turn,
        ]);
        setPickedTarget(null);
        uploadEarly(attachments);
        void readVideo(turn);
        return;
      }

      const editTarget = options.target === undefined ? target : options.target;
      const request: GenerationRequest = {
        text: text.trim(),
        target: editTarget ?? undefined,
        attachments,
        settings,
      };
      setTurns((prev) => [
        ...prev,
        {
          id: uid(),
          role: 'user',
          text: request.text,
          attachments,
          target: editTarget ?? undefined,
        },
      ]);
      setPickedTarget(null);
      uploadEarly(attachments);

      if (settings.guided && !editTarget) {
        setTurns((prev) => [
          ...prev,
          { id: uid(), role: 'questions', state: 'asking', request },
        ]);
        return;
      }
      void run(request);
    },
    [run, readVideo, uploadEarly, settings, target, account?.credits],
  );

  /** Reads a video again, or works from the script the user pasted for it. */
  const retryVideo = useCallback(
    (id: string, script?: string) => {
      const turn = turnsRef.current.find((t) => t.id === id);
      if (turn?.role === 'video') void readVideo(turn, script);
    },
    [readVideo],
  );

  const dismissVideo = useCallback(
    (id: string) => patchVideo(id, { state: 'dismissed' }),
    [patchVideo],
  );

  /**
   * The picked idea, plus a photo of the user when they want to be in it,
   * moves on to the style questions and then generates.
   */
  const chooseIdea = useCallback(
    (id: string, idea: VideoIdea, photos: Attachment[], words: string) => {
      const turn = turnsRef.current.find((t) => t.id === id);
      if (turn?.role !== 'video' || turn.state !== 'choosing' || !turn.brief) {
        return;
      }
      const request: GenerationRequest = {
        text: composeVideoPrompt({
          brief: turn.brief,
          idea,
          note: turn.note,
          withFace: photos.length > 0,
        }),
        attachments: photos,
        settings: { ...turn.settings, overlayText: words },
      };
      uploadEarly(photos);
      patchVideo(id, { state: 'done', picked: words });
      setTurns((prev) => [
        ...prev,
        { id: uid(), role: 'questions', state: 'asking', request },
      ]);
    },
    [patchVideo, uploadEarly],
  );

  /** Answers (or null to skip) for the questions turn, then generate. */
  const answerQuestions = useCallback(
    (id: string, answers: StyleAnswers | null) => {
      const turn = turnsRef.current.find((t) => t.id === id);
      if (!turn || turn.role !== 'questions' || turn.state !== 'asking') return;
      setTurns((prev) =>
        prev.map((t) =>
          t.id === id && t.role === 'questions'
            ? {
                ...t,
                state: answers ? 'done' : 'skipped',
                answers: answers ?? undefined,
              }
            : t,
        ),
      );
      void run({ ...turn.request, answers: answers ?? undefined });
    },
    [run],
  );

  /** Same request again; the server picks a new seed. */
  const rerun = useCallback(
    (id: string) => {
      const turn = turnsRef.current.find((t) => t.id === id);
      if (turn?.role === 'generation') void run(turn.request);
    },
    [run],
  );

  /**
   * Stops a run. The server refunds what it charged; a job that already
   * finished can't be cancelled, so that run is left to land.
   */
  const cancel = useCallback(
    async (id: string) => {
      const job = jobs.current.get(id);
      if (!job) return;
      const statuses = await Promise.all(job.ids.map(cancelJob));
      if (statuses.length > 0 && statuses.every((s) => s === 409)) {
        toast('It had already finished.');
        return;
      }
      job.controller.abort();
      patch(id, { phase: 'cancelled', finishedAt: Date.now() });
    },
    [patch],
  );

  const rate = useCallback(
    (id: string, feedback: 'up' | 'down') => {
      const turn = turnsRef.current.find((t) => t.id === id);
      if (turn?.role !== 'generation') return;
      patch(id, { feedback: turn.feedback === feedback ? null : feedback });
    },
    [patch],
  );

  const pickTarget = useCallback((image: ImageData | null) => {
    setPickedTarget(image);
    setFollowLatest(image !== null);
  }, []);

  /** Shows these turns as the open chat; null makes it a new one. */
  const show = useCallback(
    (id: string | null, next: Turn[]) => {
      switchTo(id, next);
      setTurns(next);
      setPickedTarget(null);
      setFollowLatest(true);
    },
    [switchTo],
  );

  const reset = useCallback(() => {
    show(null, []);
    showInUrl(null);
  }, [show, showInUrl]);

  /** Picks up an image that was still being made when its chat was left. */
  const resume = useCallback(
    async (turn: Extract<Turn, { role: 'generation' }>) => {
      if (jobs.current.has(turn.id)) return;
      const job = { controller: new AbortController(), ids: [] as string[] };
      const { signal } = job.controller;
      jobs.current.set(turn.id, job);
      try {
        const items = await findGenerations(turn, signal);
        if (signal.aborted) return;
        if (items.length === 0) {
          throw new Error(
            'This was interrupted before it started. Your credits were not used.',
          );
        }
        job.ids = items.map((item) => item.id);
        patch(turn.id, { phase: 'rendering', generationIds: job.ids });
        const images = await Promise.all(
          items.map(async (item) => {
            const urls = await waitForGeneration(queryClient, item.id, {
              signal,
            });
            return urls.map((url) => ({
              url,
              aspectRatio: item.aspect_ratio ?? turn.ratios[0],
            }));
          }),
        );
        if (signal.aborted) return;
        patch(turn.id, {
          phase: 'done',
          images: images.flat(),
          finishedAt: Date.now(),
        });
      } catch (err) {
        if (signal.aborted || isAbort(err)) return;
        patch(turn.id, {
          phase: 'failed',
          error: errorMessage(err),
          finishedAt: Date.now(),
        });
      } finally {
        jobs.current.delete(turn.id);
        refetchAccount();
      }
    },
    [patch, queryClient, refetchAccount],
  );

  /** Opens a saved chat. Returns the tab it belongs to when not this one. */
  const openChat = useCallback(
    async (id: string, isCurrent: () => boolean) => {
      const res = await axios.get(`/api/me/chats/${id}`);
      const saved: { mode: StudioMode; turns: Turn[] } = res.data.data;
      if (saved.mode !== mode) return saved.mode;
      if (!isCurrent()) return null;
      const opened = fromStored(saved.turns);
      show(id, opened);
      for (const turn of opened) {
        if (
          turn.role === 'generation' &&
          (turn.phase === 'writing' || turn.phase === 'rendering')
        ) {
          void resume(turn);
        }
      }
      return null;
    },
    [mode, resume, show],
  );

  /** Opens a past generation as the start of a conversation. */
  const loadGeneration = useCallback(
    (item: GenerationItem) => {
      const ratio =
        item.aspect_ratio && isAspectRatio(item.aspect_ratio)
          ? item.aspect_ratio
          : '16:9';
      const images = item.image_url.map((url) => ({ url, aspectRatio: ratio }));
      // It isn't a saved chat until something is added to it.
      if (chatId) showInUrl(null);
      show(null, [
        {
          id: uid(),
          role: 'user',
          text: item.prompt?.trim() || 'Past generation',
          attachments: [],
        },
        {
          id: uid(),
          role: 'generation',
          phase: 'done',
          ratios: [ratio],
          images,
          startedAt: Date.parse(item.createdAt) || Date.now(),
          finishedAt: Date.parse(item.createdAt) || Date.now(),
          request: {
            text: item.prompt ?? '',
            attachments: [],
            settings: { ...DEFAULT_SETTINGS, aspectRatios: [ratio] },
          },
        },
      ]);
    },
    [show, showInUrl, chatId],
  );

  return {
    chatId,
    openChat,
    turns,
    settings,
    setSettings,
    target,
    pickTarget,
    busy,
    suggestion,
    balance: account?.credits,
    level,
    send,
    answerQuestions,
    retryVideo,
    dismissVideo,
    chooseIdea,
    rerun,
    cancel,
    rate,
    reset,
    loadGeneration,
  };
};

export type StudioChat = ReturnType<typeof useStudioChat>;
