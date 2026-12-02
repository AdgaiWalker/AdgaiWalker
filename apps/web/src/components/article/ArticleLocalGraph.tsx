import { Link } from 'react-router-dom';
import { noteNodeId } from '@walker/shared';
import { getGraphBodies, getKnowledgeGraph } from '../../graph';
import { WEB_ROUTES } from '../../shared/routes';
import { KnowledgeGraph } from '../graph/KnowledgeGraph';

export function ArticleLocalGraph({ slug }: { slug: string }) {
  return (
    <div className="article-local-graph-inner">
      <KnowledgeGraph
        graph={getKnowledgeGraph()}
        bodies={getGraphBodies()}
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
