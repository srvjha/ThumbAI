'use client';

import { useRef, useState } from 'react';
import { Loader2, Upload, UserX, Youtube } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatCredits, type PlanLevel } from '@/config/plans';
import { cn } from '@/lib/utils';
import type { VideoIdea } from '@/types/video';
import { MAX_SCRIPT_CHARS } from '@/utils/youtube';
import { costOf } from './useStudioChat';
import type { Attachment, VideoTurn } from './types';

const optionClass = (on: boolean) =>
  cn(
    'rounded-xl border text-left transition-colors focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30',
    on ? 'border-brand bg-accent' : 'bg-background hover:border-foreground/20',
  );

const ScriptForm = ({
  problem,
  onScript,
}: {
  problem: string;
  onScript: (script: string) => void;
}) => {
  const [script, setScript] = useState('');
  const ready = script.trim().length >= 40;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onScript(script.trim());
      }}
      className='px-4 py-4'
    >
      <label htmlFor='video-script' className='text-[15px] font-medium'>
        {problem}
      </label>
      <p className='mt-0.5 text-sm text-muted-foreground'>
        Paste the script, or a few sentences on what happens in it, and I’ll
        work from that.
      </p>
      <textarea
        id='video-script'
        value={script}
        maxLength={MAX_SCRIPT_CHARS}
        onChange={(e) => setScript(e.target.value)}
        rows={5}
        className='mt-3 w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-sm focus:border-brand focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30'
      />
      <Button
        type='submit'
        variant='brand'
        size='sm'
        disabled={!ready}
        className='mt-2'
      >
        Get ideas
      </Button>
    </form>
  );
};

/** Which photo of the user to use: none, one they upload, or a video still. */
type Face = { kind: 'none' } | { kind: 'photo'; photos: Attachment[] };

const IdeaForm = ({
  turn,
  level,
  onChoose,
}: {
  turn: VideoTurn;
  level: PlanLevel;
  onChoose: (idea: VideoIdea, photos: Attachment[]) => void;
}) => {
  const brief = turn.brief!;
  const [ideaIndex, setIdeaIndex] = useState(0);
  // A photo sent along with the link already answers the question.
  const [uploaded, setUploaded] = useState<Attachment[]>(turn.attachments);
  const [face, setFace] = useState<Face | null>(
    turn.attachments.length > 0
      ? { kind: 'photo', photos: turn.attachments }
      : null,
  );
  const fileRef = useRef<HTMLInputElement>(null);

  const photos = face?.kind === 'photo' ? face.photos : [];
  const usesUpload = uploaded.length > 0 && photos === uploaded;
  const cost = costOf({ attachments: photos, settings: turn.settings }, level);

  const upload = (file?: File) => {
    if (!file) return;
    const added = [
      { id: crypto.randomUUID(), previewUrl: URL.createObjectURL(file), file },
    ];
    setUploaded(added);
    setFace({ kind: 'photo', photos: added });
  };

  return (
    <>
      <div className='space-y-5 px-4 py-4'>
        <p className='text-sm text-pretty text-muted-foreground'>
          {brief.summary}
        </p>

        <div role='group' aria-labelledby={`ideas-${turn.id}`}>
          <p id={`ideas-${turn.id}`} className='text-[15px] font-medium'>
            Pick an idea
          </p>
          <div className='mt-2 grid gap-1.5'>
            {brief.ideas.map((idea, i) => (
              <button
                key={idea.hook + i}
                type='button'
                aria-pressed={i === ideaIndex}
                onClick={() => setIdeaIndex(i)}
                className={cn(optionClass(i === ideaIndex), 'px-3 py-2.5')}
              >
                <span className='block text-sm font-semibold'>{idea.hook}</span>
                <span className='block text-xs leading-snug text-muted-foreground'>
                  {idea.concept}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div role='group' aria-labelledby={`face-${turn.id}`}>
          <p id={`face-${turn.id}`} className='text-[15px] font-medium'>
            Do you want your face in it?
          </p>
          <p className='mt-0.5 text-xs text-muted-foreground'>
            A clear photo works best. If you pick a frame, choose one where you
            are sharp, and only use people who agreed to it.
          </p>
          <div className='mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3'>
            <button
              type='button'
              aria-pressed={usesUpload}
              onClick={() => fileRef.current?.click()}
              className={cn(
                optionClass(usesUpload),
                'relative flex aspect-video flex-col items-center justify-center gap-1.5 overflow-hidden text-sm font-medium',
              )}
            >
              {uploaded.length > 0 ? (
                <>
                  <img
                    src={uploaded[0].previewUrl}
                    alt=''
                    className='absolute inset-0 size-full object-cover'
                  />
                  <span className='absolute inset-x-0 bottom-0 bg-black/65 py-1 text-center text-xs text-white'>
                    Change photo
                  </span>
                </>
              ) : (
                <>
                  <Upload className='size-4 text-muted-foreground' />
                  Upload a photo
                </>
              )}
            </button>
            {brief.frames.map((url, i) => {
              const on = photos[0]?.url === url;
              return (
                <button
                  key={url}
                  type='button'
                  aria-pressed={on}
                  aria-label={`Use frame ${i + 1} from the video`}
                  onClick={() =>
                    setFace({
                      kind: 'photo',
                      photos: [{ id: url, previewUrl: url, url }],
                    })
                  }
                  className={cn(
                    optionClass(on),
                    'aspect-video overflow-hidden',
                    on && 'ring-2 ring-brand',
                  )}
                >
                  <img src={url} alt='' className='size-full object-cover' />
                </button>
              );
            })}
            <button
              type='button'
              aria-pressed={face?.kind === 'none'}
              onClick={() => setFace({ kind: 'none' })}
              className={cn(
                optionClass(face?.kind === 'none'),
                'flex aspect-video flex-col items-center justify-center gap-1.5 text-sm font-medium',
              )}
            >
              <UserX className='size-4 text-muted-foreground' />
              No, without me
            </button>
          </div>
          <input
            ref={fileRef}
            type='file'
            accept='image/jpeg,image/png,image/webp'
            hidden
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className='flex items-center justify-end gap-3 border-t px-4 py-2.5'>
        {face && (
          <span className='text-xs tabular-nums text-muted-foreground'>
            {formatCredits(cost)} when it generates
          </span>
        )}
        <Button
          type='button'
          variant='brand'
          size='sm'
          disabled={!face}
          onClick={() => onChoose(brief.ideas[ideaIndex], photos)}
        >
          Continue
        </Button>
      </div>
    </>
  );
};

/** A YouTube link in the thread: reading it, then picking an idea and a face. */
export const VideoCard = ({
  turn,
  level,
  onChoose,
  onScript,
  onDismiss,
}: {
  turn: VideoTurn;
  level: PlanLevel;
  onChoose: (idea: VideoIdea, photos: Attachment[]) => void;
  onScript: (script: string) => void;
  onDismiss: () => void;
}) => {
  const { brief, state } = turn;

  if (state === 'dismissed' || state === 'done') {
    return (
      <p className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Youtube className='size-4 shrink-0' />
        {state === 'done' ? (
          <span>
            <span className='text-foreground'>Idea:</span> {turn.picked}
          </span>
        ) : (
          'Cancelled. Describe your video, or paste another link.'
        )}
      </p>
    );
  }

  return (
    <div className='overflow-hidden rounded-2xl border bg-card'>
      <div className='flex items-center justify-between gap-3 border-b px-4 py-2'>
        <p className='flex min-w-0 items-center gap-2 text-sm'>
          <Youtube className='size-4 shrink-0 text-muted-foreground' />
          <span className='truncate'>{brief?.title || 'Your video'}</span>
        </p>
        <Button
          type='button'
          variant='ghost'
          size='sm'
          className='text-muted-foreground'
          onClick={onDismiss}
        >
          Cancel
        </Button>
      </div>
      {state === 'reading' ? (
        <p
          role='status'
          className='flex items-center gap-2.5 px-4 py-5 text-sm text-muted-foreground'
        >
          <Loader2 className='size-4 shrink-0 animate-spin' />
          Going through your video. Long ones can take a minute or two.
        </p>
      ) : brief?.problem ? (
        <ScriptForm problem={brief.problem} onScript={onScript} />
      ) : (
        brief && <IdeaForm turn={turn} level={level} onChoose={onChoose} />
      )}
    </div>
  );
};
