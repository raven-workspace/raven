import { useNavigate, useParams } from "react-router";
import { routeKey } from "../../../engines/tabs/index";
import { useEditorTabsStore } from "../../workspace/useEditorTabsStore";
import { useRoute } from "../../workspace/useRoute";
import { FindingSplit } from "../FindingSplit/FindingSplit";
import "../FindingPage/FindingPage.scss";

/**
 * A new finding in an editor tab (`/e/:id/new-finding/:hostId?`, workspace shell): the Explorer's Add menu opens it on
 * the Target host, or with no host on the engagement (design §1.4, §5.1). The split is the one a finding's tab shows,
 * its draft kept per host; saving or leaving it closes the tab.
 */
export function NewFindingPage() {
  const { id = "", hostId = null } = useParams();
  const navigate = useNavigate();
  const route = useRoute();

  const closeTab = () => {
    const key = routeKey(id, route);
    if (key) void navigate(useEditorTabsStore.getState().closeAndReturn(id, key, route, null));
  };

  return (
    <div className="finding-page">
      <FindingSplit key={hostId ?? ""} eid={id} hostId={hostId} edit="new" onClose={closeTab} />
    </div>
  );
}
