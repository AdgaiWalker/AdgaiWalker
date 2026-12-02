/**
 * 问的结果页（/tools/result）— 呈现某一条 nextStep 与依据。
 */
import { Link, useLocation } from 'react-router-dom';
import { IntakeAnswerCard } from '../components/ui/intake/IntakeAnswerCard';
import { readIntakeResult, type IntakeResultView } from '../lib/intake-result-store';
import { dualEntry } from '../shared/dual-entry';
import { intakeTypeById } from '../shared/intake-types';

function describeBody(body: string): string {
  const text = body.replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

export function ToolsResultPage() {
  const location = useLocation();
  const fromNav = (location.state ?? null) as IntakeResultView | null;
  const data = fromNav ?? readIntakeResult();
  const copy = dualEntry.ask.result;

  if (!data) {
    return (
      <div className="measure page-head">
        <h1 className="page-title">{copy.emptyTitle}</h1>
        <p className="page-dek">{copy.emptyLead}</p>
        <p className="inline-actions">
          <Link to={dualEntry.ask.path}>回提问页再问一次</Link>
          <Link to={dualEntry.browse.path}>先去{dualEntry.browse.label}</Link>
        </p>
      </div>
    );
  }

  const { result, body, typeId } = data;

  return (
    <div className="measure ask-page">
      <header className="page-head">
        <h1 className="page-title">{copy.title}</h1>
        <p className="page-dek">{copy.lead}</p>
      </header>

      <p className="result-echo">
        {typeId ? <span className="result-echo-type">{intakeTypeById(typeId).label}</span> : null}
        <span className="result-echo-body">{describeBody(body)}</span>
        <Link to={dualEntry.ask.path}>换个卡点</Link>
      </p>

      <IntakeAnswerCard
        nextStep={result.nextStep}
        bucketId={result.bucketId}
        aiUsedFlag={result.aiUsedFlag}
        clueId={result.clueId}
        poolStatus={result.poolStatus}
        suggestedSlug={result.suggestedSlug}
        suggestedTitle={result.suggestedTitle}
        submittedBody={body}
      />
    </div>
  );
}
