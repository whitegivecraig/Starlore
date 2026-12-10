import React from 'react';
import { ArrowLeft, WandSparkles } from 'lucide-react';
import { Alert, Button, Field, Textarea } from '../ui/index.ts';

interface CharacterGenerateViewProps {
  description: string;
  busy: boolean;
  error: string | null;
  onChangeDescription: (value: string) => void;
  onBack: () => void;
  onGenerate: () => void;
}

export const CharacterGenerateView: React.FC<CharacterGenerateViewProps> = ({
  description,
  busy,
  error,
  onChangeDescription,
  onBack,
  onGenerate,
}) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
          <WandSparkles className="h-4 w-4 text-accent" /> AI 生成角色
        </h3>
        <Button
          variant="ghost"
          size="xs"
          icon={<ArrowLeft className="h-3.5 w-3.5" />}
          onClick={onBack}
        >
          返回列表
        </Button>
      </div>

      <p className="text-[11px] leading-relaxed text-fg-muted">
        用一句话或几句话描述你想要的角色——外貌、身份、性格、说话方式、你们的关系都行。
        描述越具体，生成的角色越贴合。生成后可以逐项修改再保存。
      </p>

      <Field label="角色描述">
        <Textarea
          autoFocus
          rows={7}
          value={description}
          onChange={(e) => onChangeDescription(e.target.value)}
          placeholder={
            '例如：一个在废土上修机械的沉默少女，脸上总带着油污，嘴硬心软，看到流浪小动物会偷偷喂食，说话很短、喜欢用“啧”开头。她和我是旧识，第一次重逢是在暴雨里的加油站。'
          }
        />
      </Field>

      <div className="grid gap-2 text-[11px] text-fg-subtle sm:grid-cols-2">
        <div className="rounded-[var(--radius-control)] border border-line bg-raised p-2.5">
          <span className="text-fg">会生成</span>
          <div className="mt-1 leading-relaxed">
            姓名 · 头像 · 定位 · 性格 · 口吻 · 场景 · 开场白 · 对话示例
          </div>
        </div>
        <div className="rounded-[var(--radius-control)] border border-line bg-raised p-2.5">
          <span className="text-fg">立体感</span>
          <div className="mt-1 leading-relaxed">外在习惯 + 内心执念 + 一个缺点 + 反差记忆点</div>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="md"
          icon={<WandSparkles className="h-3.5 w-3.5" />}
          loading={busy}
          disabled={!description.trim()}
          onClick={onGenerate}
        >
          {busy ? '生成中…' : '生成角色'}
        </Button>
      </div>
    </div>
  );
};
