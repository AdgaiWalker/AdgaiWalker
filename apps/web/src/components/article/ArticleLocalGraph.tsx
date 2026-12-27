import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { noteNodeId } from '@walker/shared/graph';
import { getKnowledgeGraph, loadGraphBodies } from '../../graph';
import { useBodiesRevision } from '../../lib/content-events';
import { WEB_ROUTES } from '../../shared/routes';
import { KnowledgeGraph } from '../graph/KnowledgeGraph';

const EMPTY_BODIES: Readonly<Record<string, string>> = {};

export function ArticleLocalGraph({ slug }: { slug: string }) {
  const bodiesRev = useBodiesRevision();
  const [bodiesRequired, setBodiesRequired] = useState(false);
  const [bodies, setBodies] = useState<Readonly<Record<string, string>>>(EMPTY_BODIES);
  const handleRequireBodies = useCallback(() => {
    setBodiesRequired(true);
  }, []);

  useEffect(() => {
    if (!bodiesRequired) return;
    let cancelled = false;
    void loadGraphBodies().then((next) => {
      if (!cancelled) setBodies(next);
    });
    return () => {
      cancelled = true;
    };
  }, [bodiesRequired, bodiesRev]);

  return (
    <div className="article-local-graph-inner">
      <KnowledgeGraph
        graph={getKnowledgeGraph()}
        bodies={bodies}
        local={{ centerId: noteNodeId(slug) }}
        height={300}
        compact
        onRequireBodies={handleRequireBodies}
      />
      <p className="meta article-local-graph-more">
        <Link to={`${WEB_ROUTES.graph}?focus=${encodeURIComponent(slug)}`}>全站脉络 →</Link>
      </p>
    </div>
  );
}
