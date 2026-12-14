'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar';
import { modeById } from '@/components/studio/modes';
import { useChats, useDeleteChat, useRenameChat } from '@/hooks/user/chats';
import type { ChatSummary } from '@/types/chat';

const FIRST_SHOWN = 8;

const ChatRow = ({
  chat,
  active,
  onDelete,
}: {
  chat: ChatSummary;
  active: boolean;
  onDelete: () => void;
}) => {
  const { isMobile, setOpenMobile } = useSidebar();
  const rename = useRenameChat();
  const [draft, setDraft] = useState<string | null>(null);

  const submit = () => {
    const title = draft?.trim();
    setDraft(null);
    if (!title || title === chat.title) return;
    rename.mutate(
      { id: chat.id, title },
      { onError: () => toast.error('Couldn’t rename that chat.') },
    );
  };

  if (draft !== null) {
    return (
      <SidebarMenuItem>
        <input
          autoFocus
          value={draft}
          maxLength={200}
          aria-label='Chat name'
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={submit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') setDraft(null);
          }}
          className='h-8 w-full rounded-md border border-brand bg-background px-2 text-sm focus:outline-none'
        />
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active}>
        <Link
          href={`${modeById(chat.mode).href}?chat=${chat.id}`}
          prefetch={false}
          title={chat.title}
          aria-current={active ? 'page' : undefined}
          onClick={isMobile ? () => setOpenMobile(false) : undefined}
        >
          <span>{chat.title}</span>
        </Link>
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuAction showOnHover aria-label={`Options: ${chat.title}`}>
            <MoreHorizontal />
          </SidebarMenuAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='start'
          // Focus would go back to the menu button and end the rename.
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownMenuItem onSelect={() => setDraft(chat.title)}>
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem variant='destructive' onSelect={onDelete}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
};

/** Saved studio conversations, latest first. */
export const ChatList = ({ enabled }: { enabled: boolean }) => {
  const router = useRouter();
  const pathname = usePathname();
  const openId = useSearchParams().get('chat');
  const { data: chats = [] } = useChats(enabled);
  const remove = useDeleteChat();
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState<ChatSummary | null>(null);

  if (chats.length === 0) return null;
  const shown = all ? chats : chats.slice(0, FIRST_SHOWN);

  const confirmDelete = () => {
    if (!deleting) return;
    const { id } = deleting;
    setDeleting(null);
    remove.mutate(id, {
      onSuccess: () => {
        // The studio starts a new chat when the id leaves the address.
        if (id === openId) router.push(pathname);
      },
      onError: () => toast.error('Couldn’t delete that chat.'),
    });
  };

  return (
    <SidebarGroup className='group-data-[collapsible=icon]:hidden'>
      <SidebarGroupLabel className='whitespace-nowrap'>Chats</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {shown.map((chat) => (
            <ChatRow
              key={chat.id}
              chat={chat}
              active={chat.id === openId}
              onDelete={() => setDeleting(chat)}
            />
          ))}
          {chats.length > FIRST_SHOWN && (
            <SidebarMenuItem>
              <SidebarMenuButton
                onClick={() => setAll((v) => !v)}
                className='text-xs text-muted-foreground'
              >
                {all ? 'Show fewer' : `Show all ${chats.length}`}
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarGroupContent>

      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>
              “{deleting?.title}” will be gone for good. Its images stay in your
              library.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarGroup>
  );
};
