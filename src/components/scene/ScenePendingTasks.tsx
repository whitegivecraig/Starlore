/**
 * 离队去向与返程约定：展示 / 一键催回 / 标记归来 / 手动登记。
 *
 * 表单状态内聚在本组件；写回复所需的待办 entry 由本组件按既有纯逻辑
 * （derivePendingTaskId + 字数上限）构造后交给父级提交，保证与
 * promptBuilder 的口径一致。
 */
import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import type { Character, PendingWorldTask } from '../../types/index.ts';
import {
  derivePendingTaskId,
  MAX_PENDING_DUE_CHARS,
  MAX_PENDING_TASK_CHARS,
} from '../../utils/worldState.ts';
import { Badge, Button, Field, Input } from '../ui/index.ts';

interface ScenePendingTasksProps {
  tasks: PendingWorldTask[];
  people: Character[];
  /** 是否具备「发送指令」能力（无指令通道时隐藏催回按钮） */
  canRecall: boolean;
  onAdd: (entry: PendingWorldTask) => void;
  onRemove: (task: PendingWorldTask) => void;
  onRecall: (task: PendingWorldTask) => void;
}

export const ScenePendingTasks: React.FC<ScenePendingTasksProps> = React.memo(({
  tasks,
  people,
  canRecall,
  onAdd,
  onRemove,
  onRecall,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [newTaskCharacter, setNewTaskCharacter] = useState('');
  const [newTaskTask, setNewTaskTask] = useState('');
  const [newTaskDue, setNewTaskDue] = useState('');

  const addPendingTask = () => {
    const name = newTaskCharacter.trim();
    const task = Array.from(newTaskTask.trim())
      .slice(0, MAX_PENDING_TASK_CHARS)
      .join('');
    if (!name || !task) return;
    const known = people.find((p) => p.name === name);
    const dueHint = Array.from(newTaskDue.trim())
      .slice(0, MAX_PENDING_DUE_CHARS)
      .join('');
    const entry: PendingWorldTask = {
      id: derivePendingTaskId(known?.id, name, task),
      ...(known?.id ? { characterId: known.id } : {}),
      characterName: name,
      task,
      ...(dueHint ? { dueHint } : {}),
    };
    onAdd(entry);
    setNewTaskCharacter('');
    setNewTaskTask('');
    setNewTaskDue('');
    setFormOpen(false);
  };

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] text-fg-muted">离队去向与返程约定</span>
        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="shrink-0 cursor-pointer rounded px-1 py-1 text-[11px] text-accent hover:underline"
        >
          {formOpen ? '收起' : '＋ 登记'}
        </button>
      </div>

      {tasks.length === 0 && !formOpen ? (
        <p className="text-[11px] text-fg-subtle">
          暂无离队角色。登记后，模型会在约定节点自然安排其带着进展归来。
        </p>
      ) : (
        <div className="space-y-1.5">
          {tasks.map((task) => (
            <div
              key={task.id}
              className="rounded-lg border border-line bg-inset/60 px-2 py-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-fg">
                      {task.characterName}
                    </span>
                    {task.dueHint && (
                      <Badge tone="neutral">预计 {task.dueHint}</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 break-words text-[11px] text-fg-muted">
                    {task.task}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1">
                  {canRecall && (
                    <Button
                      size="xs"
                      variant="accent-soft"
                      onClick={() => onRecall(task)}
                    >
                      安排现在回来
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onRemove(task)}
                  >
                    已归来
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {formOpen && (
        <div className="mt-1.5 space-y-1.5 rounded-lg border border-line bg-inset/40 p-2">
          <datalist id="scene-status-pending-characters">
            {people.map((person) => (
              <option key={person.id} value={person.name} />
            ))}
          </datalist>
          <Field label="角色（可选已有角色，或自由输入名字）">
            <Input
              list="scene-status-pending-characters"
              value={newTaskCharacter}
              onChange={(e) => setNewTaskCharacter(e.target.value)}
              placeholder="例如：老周"
              aria-label="离队角色"
              className="h-9 min-w-0"
            />
          </Field>
          <Field label={`去做什么（必填，${MAX_PENDING_TASK_CHARS} 字内）`}>
            <Input
              value={newTaskTask}
              onChange={(e) => setNewTaskTask(e.target.value)}
              placeholder="例如：去旧港查探线索"
              maxLength={MAX_PENDING_TASK_CHARS}
              aria-label="离队角色要去做的事"
              className="h-9 min-w-0"
            />
          </Field>
          <Field
            label={`预计何时 / 何条件返回（选填，${MAX_PENDING_DUE_CHARS} 字内）`}
          >
            <Input
              value={newTaskDue}
              onChange={(e) => setNewTaskDue(e.target.value)}
              placeholder="例如：拿到情报后 / 第2天清晨"
              maxLength={MAX_PENDING_DUE_CHARS}
              aria-label="预计返回节点"
              className="h-9 min-w-0"
            />
          </Field>
          <div className="flex justify-end">
            <Button
              size="xs"
              variant="secondary"
              icon={<Plus className="h-3 w-3" />}
              onClick={addPendingTask}
              disabled={!newTaskCharacter.trim() || !newTaskTask.trim()}
            >
              登记待办
            </Button>
          </div>
        </div>
      )}
    </div>
  );
});
