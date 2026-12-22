import type { StageOverview } from './workflow-stage.ts';
export interface InformationWorkflow {
    overview?: StageOverview;
    fields?: readonly {
        field_key: string;
    }[];
    activeNodes?: readonly {
        nodeKey: string;
        title: string;
        status: string;
        selectable?: boolean;
    }[];
    nodeKey?: string;
    title?: string;
    status?: string;
    allowedActions?: readonly string[];
}
export declare function informationField(tab: string, node: string, field: string): any;
export declare const informationTabOptions: any;
export declare function primaryInformationTab(node: string, overview?: StageOverview): any;
export declare function informationGroupTitle(tab: string, node: string, title: string): string;
export declare function informationRecordTitle(tab: string, node: string, title: string): string;
export declare function informationTabs(workflow?: InformationWorkflow): any;
