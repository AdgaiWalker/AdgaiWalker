/**
 * 下一步结论正文渲染：打字机态 / 序号步骤列表 / 单段建议（供对话流与卡片共用）。
 */
import { outlineNextStep, splitInlineMarkup } from '../../../lib/next-step-outline';

function InlineText({ text }: { text: string }) {
  return (
    <>
      {splitInlineMarkup(text).map((piece, index) => {
        if (piece.kind === 'code') return <code key={index}>{piece.text}</code>;
        if (piece.kind === 'strong') return <strong key={index}>{piece.text}</strong>;
        return <span key={index}>{piece.text}</span>;
      })}
    </>
  );
}

export function IntakeNextStepBody({
  nextStep,
  typing = false,
  visible = '',
}: {
  nextStep: string;
  typing?: boolean;
  visible?: string;
}) {
  if (typing) {
    return (
      <p className="answer-typing">
        {visible}
        <span className="answer-caret" aria-hidden />
      </p>
    );
  }

  const steps = outlineNextStep(nextStep);
  if (steps.length > 1) {
    return (
      <ol className="answer-steps" aria-live="polite">
        {steps.map((step, index) => (
          <li key={`${index}-${step}`}>
            <InlineText text={step} />
          </li>
        ))}
      </ol>
    );
  }

  return (
    <p className="answer-single" aria-live="polite">
      <InlineText text={nextStep} />
    </p>
  );
}
