import { Schema } from "effect"

export const DESCRIPTION_QUERY = `query PullRequestDescription($id: ID!) {
  node(id: $id) {
    ... on PullRequest { body }
  }
}`

export const DescriptionData = Schema.Struct({
  node: Schema.NullOr(Schema.Struct({ body: Schema.String })),
})

export const UPDATE_DESCRIPTION_MUTATION = `mutation UpdatePullRequest($pullRequestId: ID!, $body: String!) {
  updatePullRequest(input: { pullRequestId: $pullRequestId, body: $body }) {
    pullRequest { body bodyHTML updatedAt }
  }
}`

export const UpdatedDescription = Schema.Struct({
  updatePullRequest: Schema.NullOr(
    Schema.Struct({
      pullRequest: Schema.NullOr(
        Schema.Struct({
          body: Schema.String,
          bodyHTML: Schema.String,
          updatedAt: Schema.DateTimeUtcFromString,
        }),
      ),
    }),
  ),
})
