import { FREE_PLAN, PLANS } from '@/config/plans';
import { LEVEL_QUALITY } from '@/config/models';

const PLAN_COLUMNS = [FREE_PLAN, PLANS['creator-pro'], PLANS['business-elite']];

/** One row per thing that differs, in the order of PLAN_COLUMNS. */
const ROWS: { label: string; values: string[] }[] = [
  {
    label: 'Image size',
    values: PLAN_COLUMNS.map(({ level }) =>
      level === 'premium'
        ? `${LEVEL_QUALITY[level].resolution}, or 4K`
        : LEVEL_QUALITY[level].resolution,
    ),
  },
  { label: 'Detail', values: ['Standard', 'Standard', 'Highest'] },
  { label: 'Edit by chatting', values: ['No', 'Yes', 'Yes'] },
  { label: '1-credit drafts', values: ['No', 'Yes', 'Yes'] },
  { label: 'Your own photo', values: ['Yes', 'Yes', 'Yes'] },
];

/** What each plan's images are made at, side by side. */
export const PlanComparison = () => (
  <div className='overflow-x-auto rounded-xl border bg-card'>
    <table className='w-full text-left text-xs sm:text-sm'>
      <thead className='border-b bg-secondary/60 text-xs text-muted-foreground'>
        <tr>
          <th className='px-2.5 sm:px-4 py-2.5 font-medium'>
            <span className='sr-only'>Feature</span>
          </th>
          {PLAN_COLUMNS.map((plan) => (
            <th
              key={plan.id}
              scope='col'
              className='px-2.5 sm:px-4 py-2.5 font-medium'
            >
              {plan.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className='divide-y'>
        {ROWS.map((row) => (
          <tr key={row.label}>
            <th scope='row' className='px-2.5 sm:px-4 py-3 font-medium'>
              {row.label}
            </th>
            {row.values.map((value, i) => (
              <td
                key={PLAN_COLUMNS[i].id}
                className={
                  value === 'No'
                    ? 'px-2.5 sm:px-4 py-3 text-muted-foreground'
                    : 'px-2.5 sm:px-4 py-3'
                }
              >
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
