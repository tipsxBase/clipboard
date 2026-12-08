import type { Shape } from '../types';

/**
 * 命令接口 - 支持撤销/重做
 */
export interface Command {
  execute(): void;
  undo(): void;
}

/**
 * Shape 快照命令。所有新增、删除和最终变换都通过同一个命令保存前后状态，
 * 避免命令持有已被 Zustand 替换掉的数组引用。
 */
export class ShapesCommand implements Command {
  constructor(
    private before: Shape[],
    private after: Shape[],
    private apply: (shapes: Shape[]) => void
  ) {}

  execute(): void {
    this.apply([...this.after]);
  }

  undo(): void {
    this.apply([...this.before]);
  }
}

/**
 * 命令队列 - 管理撤销/重做历史
 */
export class CommandQueue {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private readonly maxHistory: number;

  constructor(maxHistory = 50) {
    this.maxHistory = maxHistory;
  }

  execute(command: Command): void {
    command.execute();
    this.undoStack.push(command);
    this.redoStack = [];
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
  }

  undo(): boolean {
    const command = this.undoStack.pop();
    if (command) {
      command.undo();
      this.redoStack.push(command);
      return true;
    }
    return false;
  }

  redo(): boolean {
    const command = this.redoStack.pop();
    if (command) {
      command.execute();
      this.undoStack.push(command);
      return true;
    }
    return false;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
