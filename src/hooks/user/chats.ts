import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import type { ChatSummary } from '@/types/chat';

export const CHATS_KEY = ['me', 'chats'];

export const useChats = (enabled: boolean) =>
  useQuery<ChatSummary[]>({
    queryKey: CHATS_KEY,
    queryFn: async () => (await axios.get('/api/me/chats')).data.data,
    enabled,
    staleTime: 30_000,
  });

export const useRenameChat = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      axios.patch(`/api/me/chats/${id}`, { title }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHATS_KEY }),
  });
};

export const useDeleteChat = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => axios.delete(`/api/me/chats/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CHATS_KEY }),
  });
};
