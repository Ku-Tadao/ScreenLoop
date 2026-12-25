using System.Text.Json;

namespace ScreenLoop.Backend.App
{
    internal static class StateDiff
    {
        /// <summary>The properties of <paramref name="current"/> that differ from what was sent before.</summary>
        public static Dictionary<string, JsonElement> GetChanges(JsonElement? sent, JsonElement current)
        {
            var changes = new Dictionary<string, JsonElement>();
            foreach (JsonProperty property in current.EnumerateObject())
            {
                // The meter level has its own message; here it only belongs in a complete state.
                bool changed = sent is not { } previous ||
                    (property.Name != "systemAudioLevel" &&
                     !(previous.TryGetProperty(property.Name, out JsonElement old) && JsonElement.DeepEquals(old, property.Value)));
                if (changed)
                    changes[property.Name] = property.Value;
            }
            return changes;
        }
    }
}
