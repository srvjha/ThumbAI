import 'server-only';
import { cookies } from 'next/headers';
import {
  SIDEBAR_STATE_COOKIE,
  SIDEBAR_WIDTH_COOKIE,
  parseSidebarWidth,
} from './sidebar-config';

/** Initial sidebar state: open, unless the user has closed it themselves. */
export const getSidebarDefaults = async () => {
  const jar = await cookies();
  const saved = jar.get(SIDEBAR_STATE_COOKIE)?.value;
  return {
    defaultOpen: saved !== 'false',
    defaultWidth: parseSidebarWidth(jar.get(SIDEBAR_WIDTH_COOKIE)?.value),
  };
};
