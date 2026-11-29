import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { noteNodeId } from '@walker/shared';
import { getGraphBodies, getKnowledgeGraph } from '../../graph';
import { dualEntry } from '../../shared/dual-entry';
import { WEB_ROUTES } from '../../shared/routes';
import { KnowledgeGraph } from '../graph/KnowledgeGraph';
import { createContentGraphDomain } from '../graph/domains';

export function ArticleLocalGraph({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const graph = getKnowledgeGraph();
  const bodies = getGraphBodies();
  const domain = useMemo(
    () => createContentGraphDomain({ browsePath: dualEntry.browse.path, bodies, navigate }),
    [bodies, navigate],
  );

  return (
    <div className="article-local-graph-inner">
      <KnowledgeGraph
        graph={graph}
        domain={domain}
        local={{ centerId: noteNodeId(slug) }}
        height={300}
        compact
      />
      <p className="meta article-local-graph-more">
        <Link to={`${WEB_ROUTES.graph}?focus=${encodeURIComponent(slug)}`}>全站脉络 →</Link>
      </p>
    </div>
  );
}
