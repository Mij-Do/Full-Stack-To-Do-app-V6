'use client';

import { Fragment, startTransition, useOptimistic, useRef, useState } from 'react';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ITodos } from '@/interfaces';
import { Badge } from './ui/badge';
import TodosTableActions from './TodosTableActions';
import { formatDueDate, truncateDescription } from '@/lib/utils';
import type { TaskPriority } from '@/lib/validations/task';
import { deleteTodoAction, toggleTodoAction } from '@/prisma/actions/todo.action';
import SubtaskChecklist from '@/components/SubtaskChecklist';
import { useToast } from '@/components/ui/toast-provider';

interface IProps {
  todos: ITodos[];
  emptyMessage?: string;
}

type TodoAction =
  | { type: 'delete'; id: string }
  | { type: 'restore'; todo: ITodos; index: number };

type TodoToggleOverride = { completed: boolean; status: 'pending' | 'committed' };

type TodoToggleState = { source: ITodos[]; overrides: Map<string, TodoToggleOverride> };

type StatusFilter = 'all' | 'active' | 'completed';

type SortOrder = 'newest' | 'oldest';

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
];

const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
];

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

const PRIORITY_VARIANTS = {
  low: 'secondary',
  medium: 'outline',
  high: 'destructive',
} as const;

const recurrenceLabel = (todo: ITodos) => {
  if (!todo.recurrence) return null;
  if (!todo.recurrence.active) return 'Recurrence stopped';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[todo.recurrence.frequency];
  const frequency = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' }[todo.recurrence.frequency];
  return todo.recurrence.interval === 1 ? `Repeats ${frequency}` : `Every ${todo.recurrence.interval} ${unit}s`;
};

const getCreatedAtTime = (value?: Date | string): number | null => {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
};

const sortByCreatedAt = (items: ITodos[], order: SortOrder): ITodos[] => {
  const dated: { item: ITodos; time: number }[] = [];
  const undated: ITodos[] = [];

  items.forEach((item) => {
    const time = getCreatedAtTime(item.createdAt);
    if (time === null) {
      undated.push(item);
    } else {
      dated.push({ item, time });
    }
  });

  dated.sort((a, b) => (order === 'newest' ? b.time - a.time : a.time - b.time));

  return [...dated.map(({ item }) => item), ...undated];
};

export default function TodoTable({
  todos: initialTodos,
  emptyMessage = "You don't have any todos yet.",
}: IProps) {
  const toast = useToast();
  const [optimisticTodos, updateTodos] = useOptimistic<ITodos[], TodoAction>(initialTodos, (state, action) => {
    switch (action.type) {
      case 'delete':
        return state.filter((todo) => todo.id !== action.id);
      case 'restore': {
        if (state.some((todo) => todo.id === action.todo.id)) return state;
        const index = Math.min(action.index, state.length);
        return [...state.slice(0, index), action.todo, ...state.slice(index)];
      }
      default:
        return state;
    }
  });
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const pendingIdsRef = useRef<Record<string, boolean>>({});
  const [toggleState, setToggleState] = useState<TodoToggleState>(() => ({
    source: initialTodos,
    overrides: new Map(),
  }));
  if (toggleState.source !== initialTodos) {
    const incomingTodos = new Map(initialTodos.map((todo) => [todo.id, todo] as const));
    setToggleState({
      source: initialTodos,
      overrides: new Map(
        [...toggleState.overrides].filter(([id, override]) => {
          if (override.status === 'pending') return true;
          const serverTodo = incomingTodos.get(id);
          return serverTodo !== undefined && serverTodo.completed !== override.completed;
        })
      ),
    });
  }
  const todos = optimisticTodos.map((todo) => {
    const override = toggleState.overrides.get(todo.id);
    return override === undefined ? todo : { ...todo, completed: override.completed };
  });

  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortOrder>('newest');

  const setPending = (id: string, value: boolean) => {
    pendingIdsRef.current = {
      ...pendingIdsRef.current,
      [id]: value,
    };
    setPendingIds((current) => ({
      ...current,
      [id]: value,
    }));
  };

  const handleToggle = async (todo: ITodos) => {
    if (pendingIdsRef.current[todo.id]) return;

    const nextCompleted = !todo.completed;
    const previousOverride = toggleState.overrides.get(todo.id);
    setError(null);
    setToggleState((current) => {
      const overrides = new Map(current.overrides);
      overrides.set(todo.id, { completed: nextCompleted, status: 'pending' });
      return { ...current, overrides };
    });
    setPending(todo.id, true);

    try {
      await toggleTodoAction({ id: todo.id, completed: nextCompleted });
      setToggleState((current) => {
        const overrides = new Map(current.overrides);
        const serverTodo = current.source.find((item) => item.id === todo.id);
        if (!serverTodo || serverTodo.completed === nextCompleted) {
          overrides.delete(todo.id);
        } else {
          overrides.set(todo.id, { completed: nextCompleted, status: 'committed' });
        }
        return { ...current, overrides };
      });
    } catch (actionError) {
      console.error('Failed to update completion status', actionError);
      setToggleState((current) => {
        const overrides = new Map(current.overrides);
        if (previousOverride) {
          overrides.set(todo.id, previousOverride);
        } else {
          overrides.delete(todo.id);
        }
        return { ...current, overrides };
      });
      setError('Failed to update the task status. The change was reverted, please try again.');
    } finally {
      setPending(todo.id, false);
    }
  };

  const handleDelete = async (id: string) => {
    if (pendingIdsRef.current[id]) return;

    const todoIndex = todos.findIndex((todo) => todo.id === id);
    if (todoIndex === -1) return;
    const deletedTodo = todos[todoIndex];
    setError(null);
    setPending(id, true);

    try {
      await new Promise<void>((resolve) => {
        startTransition(async () => {
          updateTodos({ type: 'delete', id });

          try {
            await deleteTodoAction({ id });
            toast.success('Todo deleted successfully.');
          } catch {
            updateTodos({ type: 'restore', todo: deletedTodo, index: todoIndex });
            toast.error('Failed to delete the task. It is still in your list, please try again.');
          } finally {
            resolve();
          }
        });
      });
    } finally {
      setPending(id, false);
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const filteredTodos = todos.filter((todo) => {
    const matchesStatus =
      status === 'all' || (status === 'active' ? !todo.completed : todo.completed);
    const matchesQuery =
      normalizedQuery.length === 0 ||
      todo.title.toLowerCase().includes(normalizedQuery) ||
      (todo.body ?? '').toLowerCase().includes(normalizedQuery);
    return matchesStatus && matchesQuery;
  });

  const visibleTodos = sortByCreatedAt(filteredTodos, sort);
  const priorityBadge = (priority?: TaskPriority | null) => {
    const value = priority ?? 'medium';
    return <Badge variant={PRIORITY_VARIANTS[value]}>{PRIORITY_LABELS[value]}</Badge>;
  };

  const activeCount = todos.filter((todo) => !todo.completed).length;
  const completedCount = todos.length - activeCount;

  const errorBanner = error ? (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <span>{error}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto shrink-0 px-2 py-1 text-destructive"
        onClick={() => setError(null)}
        aria-label="Dismiss error"
      >
        Dismiss
      </Button>
    </div>
  ) : null;

  if (!todos.length) {
    return (
      <div className="w-full space-y-4">
        {errorBanner}
        <div className="w-full rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {emptyMessage}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-4">
      {errorBanner}

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div className="w-full sm:max-w-xs sm:shrink-0">
          <Label htmlFor="todo-search" className="sr-only">
            Search tasks
          </Label>
          <Input
            id="todo-search"
            type="search"
            placeholder="Search title or description"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Filter tasks by status" className="flex flex-wrap gap-2">
            {STATUS_FILTERS.map((filter) => (
              <Button
                key={filter.value}
                type="button"
                size="sm"
                className="min-h-11 lg:min-h-0"
                variant={status === filter.value ? 'default' : 'outline'}
                aria-pressed={status === filter.value}
                onClick={() => setStatus(filter.value)}
              >
                {filter.label}
              </Button>
            ))}
          </div>
          <div role="group" aria-label="Sort tasks" className="flex flex-wrap gap-2">
            {SORT_OPTIONS.map((option) => (
              <Button
                key={option.value}
                type="button"
                size="sm"
                className="min-h-11 lg:min-h-0"
                variant={sort === option.value ? 'default' : 'outline'}
                aria-pressed={sort === option.value}
                onClick={() => setSort(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-sm text-muted-foreground" role="status" aria-live="polite">Showing {filteredTodos.length} of {todos.length} tasks · {activeCount} active · {completedCount} completed (all tasks)</p>

      {filteredTodos.length === 0 ? (
        <div
          role="status"
          className="w-full rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground"
        >
          <p>No tasks match your search and filter.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => {
              setQuery('');
              setStatus('all');
            }}
          >
            Clear search and filters
          </Button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:hidden">
            {visibleTodos.map((todo) => (
              <div key={todo.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-2">
                    <h3 className="wrap-anywhere font-semibold">
                      {todo.title}
                      {todo.todoType === 'withSubtasks' && <span className="ml-2 inline-flex rounded-[5px] border px-2 py-0.5 text-xs font-medium text-muted-foreground">Todo with Subtasks</span>}
                      {recurrenceLabel(todo) && <span className="ml-2 inline-flex rounded-[5px] border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary">{recurrenceLabel(todo)}</span>}
                    </h3>
                    {todo.body && (
                      <p className="wrap-anywhere text-sm text-muted-foreground">
                        {truncateDescription(todo.body)}
                      </p>
                    )}
                  </div>
                  {todo.completed ? <Badge>Completed</Badge> : <Badge variant="destructive">Uncompleted</Badge>}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <span>Due: {formatDueDate(todo.dueDate)}</span>
                  <span className="flex items-center gap-2">
                    Priority: {priorityBadge(todo.priority)}
                  </span>
                </div>
                <div className="mt-4 flex justify-end border-t pt-3">
                  <TodosTableActions
                    todo={todo}
                    onDelete={handleDelete}
                    onToggle={handleToggle}
                    isPending={Boolean(pendingIds[todo.id])}
                  />
                </div>
                {todo.todoType === 'withSubtasks' && <SubtaskChecklist todoId={todo.id} initialSubtasks={todo.subtasks} />}
              </div>
            ))}
            <div className="flex items-center justify-between rounded-lg bg-muted/50 p-3 text-sm font-medium">
              <span>Visible</span>
              <span>{filteredTodos.length} of {todos.length}</span>
            </div>
          </div>

          <div className="hidden w-full md:block">
            <Table>
              <TableCaption>Your Todos.</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Body</TableHead>
                  <TableHead>Completed</TableHead>
                  <TableHead>Due Date</TableHead>
                  <TableHead>Priority</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleTodos.map((todo) => (
                  <Fragment key={todo.id}>
                  <TableRow key={todo.id} className={todo.todoType === 'withSubtasks' ? 'border-x border-t border-b-0 [&>td]:border-b-0' : undefined}>
                    <TableCell className="wrap-anywhere whitespace-normal font-medium">
                      <div className={todo.todoType === 'withSubtasks' ? 'rounded-[5px] border-l-[5px] border-primary/40 py-1 pl-3' : undefined}>
                        <span>{todo.title}</span>
                        {todo.todoType === 'withSubtasks' && <span className="ml-2 text-xs font-normal text-muted-foreground">Todo with Subtasks</span>}
                        {recurrenceLabel(todo) && <span className="ml-2 inline-flex rounded-[5px] border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs font-normal text-primary">{recurrenceLabel(todo)}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="wrap-anywhere whitespace-normal">
                      {todo.body ? truncateDescription(todo.body) : null}
                    </TableCell>
                    <TableCell>
                      {todo.completed ? <Badge>Completed</Badge> : <Badge variant="destructive">Uncompleted</Badge>}
                    </TableCell>
                    <TableCell>{formatDueDate(todo.dueDate)}</TableCell>
                    <TableCell>{priorityBadge(todo.priority)}</TableCell>
                    <TableCell className="text-right">
                      <TodosTableActions
                        todo={todo}
                        onDelete={handleDelete}
                        onToggle={handleToggle}
                        isPending={Boolean(pendingIds[todo.id])}
                      />
                    </TableCell>
                  </TableRow>
                  {todo.todoType === 'withSubtasks' && <TableRow key={`${todo.id}-subtasks`} className="border-x border-b"><TableCell colSpan={6} className="py-1"><SubtaskChecklist todoId={todo.id} initialSubtasks={todo.subtasks} /></TableCell></TableRow>}
                  </Fragment>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={5}>Visible</TableCell>
                  <TableCell className="text-right">{filteredTodos.length} of {todos.length}</TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
