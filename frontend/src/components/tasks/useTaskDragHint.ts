import { useAccountHints } from '../../auth/accountHintsContext';

export function useTaskDragHint() {
  const account = useAccountHints();
  const visible = Boolean(account && !account.state.task_drag_done);
  const retire = (event: 'moved' | 'dismissed') => {
    if (visible) account?.record({ hint: 'task-drag', event: event === 'moved' ? 'used' : event });
  };
  return { visible, retire };
}
